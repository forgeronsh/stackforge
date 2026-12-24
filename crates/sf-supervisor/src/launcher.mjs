// The launcher of the Forgeron Runtime (stackforge dev, and each app of a server). The host writes this file into its state
// folder and runs it with the project's own JavaScript runtime (Bun, or Node 22.18 and later):
//   <runtime> launcher.mjs <entry module>
// It imports the bundle's entry module, whose default export is `{ fetch(request, env, ctx) }`
// as on the Forgeron Runtime, and serves it on the Unix socket STACKFORGE_APP_URL names. The app
// reaches the host through env.host (host-api/1, STACKFORGE_HOST_URL and STACKFORGE_HOST_TOKEN).
import { AsyncLocalStorage } from "node:async_hooks";
import { rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

const entry = process.argv[2];
const listen = process.env.STACKFORGE_APP_URL ?? "";
if (!entry || !listen.startsWith("unix:")) {
  console.error("launcher: usage: launcher.mjs <entry>, with STACKFORGE_APP_URL=unix:<path>");
  process.exit(2);
}
const socket = listen.slice("unix:".length);

// Follows a run through its promises: the SDK puts `console.log` in the log of the request that
// wrote it.
globalThis[Symbol.for("stackforge.run-context")] = new AsyncLocalStorage();

const mod = await import(pathToFileURL(entry).href);
const app = mod.default;
if (!app || typeof app.fetch !== "function") {
  console.error(`launcher: ${entry} has no default export with a fetch(request, env, ctx) method`);
  process.exit(3);
}

const env = Object.freeze({
  host: Object.freeze({
    url: process.env.STACKFORGE_HOST_URL,
    token: process.env.STACKFORGE_HOST_TOKEN,
  }),
  dev: process.env.STACKFORGE_DEV === "1",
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
  Bun.serve({ unix: socket, fetch: handle });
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

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    rmSync(socket, { force: true });
    process.exit(0);
  });
}
