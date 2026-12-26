// The launcher of the Forgeron Runtime (stackforge dev, and each app of a server). The host writes this file into its state
// folder and runs it with the project's own JavaScript runtime (Bun, or Node 22.18 and later):
//   <runtime> launcher.mjs <entry module>
// It imports the bundle's entry module, whose default export is `{ fetch(request, env, ctx) }`
// as on the Forgeron Runtime, and serves it on the Unix socket STACKFORGE_APP_URL names. The app
// reaches the host through env.host (host-api/1, STACKFORGE_HOST_URL and STACKFORGE_HOST_TOKEN).
//
// The app's code finds here what it finds on Forgeron Cloud, so that what runs on one runs on the
// other: the global fetch, WebSocket and EventSource reach nothing but the host (the internet is
// `ctx.http.fetch`), and in `stackforge dev` `process.env` is empty. This is for fidelity, not a
// sandbox: the isolation of a server's apps is the supervisor's work.
import { AsyncLocalStorage } from "node:async_hooks";
import { rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

const proc = globalThis.process;
const entry = proc.argv[2];
const listen = proc.env.STACKFORGE_APP_URL ?? "";
if (!entry || !listen.startsWith("unix:")) {
  console.error("launcher: usage: launcher.mjs <entry>, with STACKFORGE_APP_URL=unix:<path>");
  proc.exit(2);
}
const socket = listen.slice("unix:".length);
const dev = proc.env.STACKFORGE_DEV === "1";
const hostUrl = proc.env.STACKFORGE_HOST_URL ?? "";
const hostToken = proc.env.STACKFORGE_HOST_TOKEN;
const origin = proc.env.STACKFORGE_APP_ORIGIN;
const parentPipe = proc.env.STACKFORGE_PARENT_PIPE === "1";

const closed = (what) =>
  new TypeError(
    `The app's code cannot open a connection of its own (${what}). ` +
      "Use ctx.http.fetch: it reaches the hosts that network.fetch lists in app.ts.",
  );
const openFetch = globalThis.fetch;
const hostSocket = hostUrl.startsWith("unix:") ? hostUrl.slice("unix:".length) : undefined;
globalThis.fetch = async function fetch(input, init) {
  const url = typeof input === "string" ? input : (input?.url ?? String(input));
  // The SDK's calls to the host (host-api/1), and addresses that open no connection.
  const toHost =
    hostSocket !== undefined
      ? init?.unix === hostSocket
      : hostUrl !== "" && url.startsWith(`${hostUrl.replace(/\/$/, "")}/`);
  if (toHost || /^(?:data|blob):/i.test(url)) return openFetch(input, init);
  let where = "fetch";
  try {
    // The host's name only: a path or a query may hold a secret.
    where = `fetch to ${new URL(url).host}`;
  } catch {
    // Not an address: the message goes without it.
  }
  throw closed(where);
};
for (const name of ["WebSocket", "EventSource"]) {
  if (!(name in globalThis)) continue;
  globalThis[name] = class {
    constructor() {
      throw closed(name);
    }
  };
}

// A setting read from the environment here would be missing on Forgeron Cloud: a secret is read
// with ctx.secrets.get.
if (dev) proc.env = {};

// Follows a run through its promises: the SDK puts `console.log` in the log of the request that
// wrote it.
globalThis[Symbol.for("stackforge.run-context")] = new AsyncLocalStorage();

const mod = await import(pathToFileURL(entry).href);
const app = mod.default;
if (!app || typeof app.fetch !== "function") {
  console.error(`launcher: ${entry} has no default export with a fetch(request, env, ctx) method`);
  proc.exit(3);
}

const env = Object.freeze({
  host: Object.freeze({
    url: hostUrl,
    token: hostToken,
  }),
  dev,
  // Where people reach the app (`app.url`).
  ...(origin ? { origin } : {}),
});
const ctx = {
  waitUntil(promise) {
    Promise.resolve(promise).catch((error) => console.error(error));
  },
  passThroughOnException() {},
};

// The watchdog's probe: answered here, before the app, so that only a blocked event loop fails it.
const PING = "/__stackforge/ping";

async function handle(request) {
  if (new URL(request.url).pathname === PING) return new Response("pong");
  try {
    const response = await app.fetch(request, env, ctx);
    return response instanceof Response ? response : new Response("No response", { status: 500 });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    return new Response(`Unhandled error in the app:\n\n${message}`, {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
}

rmSync(socket, { force: true });

if (typeof Bun !== "undefined") {
  // Bun cuts a request that says nothing for 10 seconds: an answer of a model takes longer. The
  // watchdog is what stops an app that hangs.
  Bun.serve({ unix: socket, fetch: handle, idleTimeout: 0 });
} else {
  const { createServer } = await import("node:http");
  const { Readable } = await import("node:stream");
  const server = createServer(async (req, res) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) for (const v of value) headers.append(name, v);
      else if (value !== undefined) headers.set(name, value);
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const request = new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      duplex: hasBody ? "half" : undefined,
    });
    const response = await handle(request);
    res.writeHead(response.status, [...response.headers]);
    if (response.body) {
      for await (const chunk of response.body) res.write(chunk);
    }
    res.end();
  });
  server.listen(socket);
}

// A host that dies at once (kill -9) stops no one: its end of our standard input closes instead.
if (parentPipe) {
  proc.stdin.on("end", () => {
    rmSync(socket, { force: true });
    proc.exit(0);
  });
  proc.stdin.on("error", () => proc.exit(0));
  proc.stdin.resume();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  proc.on(signal, () => {
    rmSync(socket, { force: true });
    proc.exit(0);
  });
}
