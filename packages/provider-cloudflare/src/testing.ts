/**
 * Runs a platform worker in workerd, the runtime of Cloudflare Workers, for the tests: the entry
 * is bundled by Rolldown, the hosts' Durable Objects keep SQLite on a temporary disk. No
 * Cloudflare account and no network: what runs is the open source workerd binary.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "rolldown";

/** The QuickJS of code mode: a `.wasm` module of the Worker, as wrangler makes it when bundling. */
const QUICKJS_WASM = "@jitl/quickjs-wasmfile-release-sync/wasm";

export interface WorkerdOptions {
  /** The entry of the platform worker (TypeScript). */
  entry: string;
  /** Durable Object classes the entry exports, with the binding that names each. */
  durableObjects: Record<string, string>;
  /** Text bindings (`env.NAME`). */
  text?: Record<string, string>;
  /** Names of Worker Loader bindings (Dynamic Workers). */
  loaders?: string[];
  /** Service bindings to a named entrypoint of the worker itself (`env.NAME.method()`). */
  entrypoints?: Record<string, string>;
  /** Service bindings to an HTTP server of this computer (`127.0.0.1:<port>`). */
  servers?: Record<string, string>;
  /** Lets the worker reach this computer, and trust the certificates of this authority (PEM). */
  authority?: string;
  compatibilityDate?: string;
}

export interface Workerd {
  url: string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  dispose(): Promise<void>;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

const capnp = (value: string) => JSON.stringify(value);

export async function startWorkerd(options: WorkerdOptions): Promise<Workerd> {
  const dir = mkdtempSync(join(tmpdir(), "sf-workerd-"));
  const out = await build({
    input: options.entry,
    platform: "neutral",
    // What a Worker is bundled with (wrangler's conditions): the QuickJS comes as a wasm module.
    resolve: { conditionNames: ["workerd", "worker", "import", "module", "default"] },
    external: [/^cloudflare:/, QUICKJS_WASM],
    write: false,
    output: { format: "esm", codeSplitting: false },
  });
  const chunk = out.output.find((o) => o.type === "chunk" && o.isEntry);
  if (!chunk || chunk.type !== "chunk") throw new Error("rolldown made no entry chunk");
  writeFileSync(join(dir, "worker.js"), chunk.code);
  const wasm = createRequire(import.meta.url).resolve(QUICKJS_WASM);
  copyFileSync(wasm, join(dir, "quickjs.wasm"));
  mkdirSync(join(dir, "storage"));
  const port = await freePort();
  const bindings = [
    ...Object.entries(options.durableObjects).map(
      ([binding, className]) =>
        `(name = ${capnp(binding)}, durableObjectNamespace = ${capnp(className)})`,
    ),
    ...Object.entries(options.text ?? {}).map(
      ([name, value]) => `(name = ${capnp(name)}, text = ${capnp(value)})`,
    ),
    ...(options.loaders ?? []).map((name) => `(name = ${capnp(name)}, workerLoader = ())`),
    ...Object.entries(options.entrypoints ?? {}).map(
      ([name, entrypoint]) =>
        `(name = ${capnp(name)}, service = (name = "main", entrypoint = ${capnp(entrypoint)}))`,
    ),
    ...Object.keys(options.servers ?? {}).map(
      (name) => `(name = ${capnp(name)}, service = ${capnp(`server-${name}`)})`,
    ),
  ];
  const namespaces = Object.values(options.durableObjects).map(
    (className) =>
      `(className = ${capnp(className)}, uniqueKey = ${capnp(`sf-${className}`)}, enableSql = true)`,
  );
  writeFileSync(
    join(dir, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .worker),
    (name = "storage", disk = (path = ${capnp(join(dir, "storage"))}, writable = true)),
    ${Object.entries(options.servers ?? {})
      .map(
        ([name, address]) =>
          `(name = ${capnp(`server-${name}`)}, external = (address = ${capnp(address)}, http = ())),`,
      )
      .join("\n    ")}
    ${
      options.authority === undefined
        ? ""
        : `(name = "internet", network = (allow = ["public", "private"], tlsOptions = (trustedCertificates = [${capnp(options.authority)}]))),`
    }
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
);
const worker :Workerd.Worker = (
  modules = [
    (name = "worker.js", esModule = embed "worker.js"),
    (name = ${capnp(QUICKJS_WASM)}, wasm = embed "quickjs.wasm"),
  ],
  compatibilityDate = ${capnp(options.compatibilityDate ?? "2026-12-01")},
  bindings = [${bindings.join(", ")}],
  durableObjectNamespaces = [${namespaces.join(", ")}],
  durableObjectStorage = (localDisk = "storage"),
);
`,
  );
  const require = createRequire(import.meta.url);
  const binary = (require("workerd") as { default: string }).default;
  // Worker Loaders (Dynamic Workers) are still experimental in workerd.
  const flags = (options.loaders ?? []).length > 0 ? ["--experimental"] : [];
  const child: ChildProcess = spawn(binary, ["serve", ...flags, join(dir, "config.capnp")], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`workerd exited with ${child.exitCode}`);
    try {
      await fetch(url, { method: "HEAD" });
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("workerd did not start in 20 s");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return {
    url,
    fetch: (path, init) => fetch(`${url}${path}`, init),
    async dispose() {
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      // It waits 10 seconds for a WebSocket that is still open.
      const late = setTimeout(() => child.kill("SIGKILL"), 1000);
      await gone;
      clearTimeout(late);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
