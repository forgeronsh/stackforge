/**
 * Where the platform finds an app's code, in either of the two ways Forgeron Cloud can run it,
 * chosen by the platform worker's `SF_APP_CODE`:
 *
 * - `loader` (the default): the app's modules, kept on R2 by bundle digest, are loaded by a Worker
 *   Loader (Dynamic Workers). Any Workers Paid account has it.
 * - `namespace`: one script per bundle digest in a Workers for Platforms dispatch namespace.
 *
 * The rest of the platform is the same in both: the front door, the hosts, the tickets and the
 * capability do not know which one runs the code.
 */
import { BUNDLE_INDEX, BundleSchema, bundleDigest } from "@stackforge/contracts/bundle";

import type { BackupStore } from "./backup.ts";
import type { AppCode } from "./hosts.ts";

/** An app version uploaded to a Workers for Platforms namespace, one script per version. */
export function namespaceCode(
  namespace: {
    get(name: string, args?: { props?: unknown }): { fetch(request: Request): Promise<Response> };
  },
  script: string,
): AppCode {
  return { entrypoint: (props) => namespace.get(script, { props }) };
}

/** A module as a Worker Loader takes it: a `.js` text, or typed. */
export type WorkerModule =
  | string
  | { js: string }
  | { text: string }
  | { json: unknown }
  | { data: ArrayBuffer }
  | { wasm: ArrayBuffer };

/** The modules of an app version, and the one that runs first. */
export interface WorkerModules {
  mainModule: string;
  modules: Record<string, WorkerModule>;
}

/** An app version loaded by a Worker Loader (Dynamic Workers): its modules by digest. */
export function loadedCode(
  loader: {
    get(
      id: string,
      code: () => Promise<{
        compatibilityDate: string;
        compatibilityFlags: string[];
        mainModule: string;
        modules: Record<string, WorkerModule>;
        globalOutbound: null;
        tails?: unknown[];
      }>,
    ): {
      getEntrypoint(
        name?: string,
        options?: { props?: unknown },
      ): { fetch(request: Request): Promise<Response> };
    };
  },
  id: string,
  modules: () => Promise<WorkerModules>,
  /** Makes the tail that keeps this code's logs and errors (`ctx.exports.AppLogTail`), if any. */
  tail?: () => unknown,
): AppCode {
  // Asked for only when a request or a job comes: an App Host merely checking that it has code
  // loads nothing (a Worker Loader keeps what it loaded by id; workerd keeps a failed load too).
  const worker = () =>
    loader.get(id, async () => ({
      compatibilityDate: "2026-12-01",
      // Only `node:async_hooks`, for `sf-run-context.js`: no other Node module.
      compatibilityFlags: ["nodejs_als"],
      ...(await modules()),
      // An app reaches nothing but its host: no fetch to the internet from its code.
      globalOutbound: null,
      // Workers Logs holds only the platform's own logs: a tail brings the app's in.
      ...(tail === undefined ? {} : { tails: [tail()] }),
    }));
  return { entrypoint: (props) => worker().getEntrypoint(undefined, { props }) };
}

export type CodeMode = "loader" | "namespace";

/** The bindings that say how the platform worker runs app code. */
export interface CodeBindings {
  /** `loader` (default) or `namespace`. */
  SF_APP_CODE?: string;
  /** The Worker Loader (`loader` mode). */
  SF_LOADER?: Parameters<typeof loadedCode>[0];
  /** This worker's own `AppLogTail`, as a service binding: the tail of a Durable Object's loads. */
  SF_APP_TAIL?: unknown;
  /** The dispatch namespace (`namespace` mode). */
  SF_APP_NAMESPACE?: Parameters<typeof namespaceCode>[0];
}

/** The mode `SF_APP_CODE` names, with what it needs bound; anything else is a deploy error. */
export function codeMode(env: CodeBindings): CodeMode {
  const mode = env.SF_APP_CODE ?? "loader";
  if (mode === "loader") {
    if (env.SF_LOADER === undefined) throw new Error("SF_APP_CODE=loader needs SF_LOADER");
    return mode;
  }
  if (mode === "namespace") {
    if (env.SF_APP_NAMESPACE === undefined)
      throw new Error("SF_APP_CODE=namespace needs SF_APP_NAMESPACE");
    return mode;
  }
  throw new Error(`SF_APP_CODE is "${mode}": it is "loader" or "namespace"`);
}

/** The key of a version's modules in the code store. */
export const codeKey = (digest: string) => `code/${digest.replace(/^sha256:/, "")}.json`;

/**
 * The name of a version's script in the dispatch namespace: short enough for any script name,
 * and still 128 bits of its digest.
 */
export const scriptName = (digest: string) => `sf-${digest.replace(/^sha256:/, "").slice(0, 32)}`;

/**
 * The first module a loaded app runs, before any of its own: the Cache API always misses. It is
 * one for the whole platform, so a cache would carry one Organization's answers to another's. The host is an app's only storage.
 */
const NO_CACHE = `const miss = Object.freeze({
  match: async () => undefined,
  matchAll: async () => [],
  put: async () => undefined,
  add: async () => undefined,
  addAll: async () => undefined,
  delete: async () => false,
  keys: async () => [],
});
const storage = Object.freeze({
  default: miss,
  open: async () => miss,
  has: async () => false,
  delete: async () => false,
  keys: async () => [],
  match: async () => undefined,
});
Object.defineProperty(globalThis, "caches", { value: storage, writable: false, configurable: false });
`;

/**
 * What follows a run through its promises, for the SDK to put `console.log` in the log of the
 * request that wrote it (`runtime/telemetry.ts`): an isolate answers several at once.
 */
const RUN_CONTEXT = `import { AsyncLocalStorage } from "node:async_hooks";
globalThis[Symbol.for("stackforge.run-context")] = new AsyncLocalStorage();
`;

/** The platform's own modules: `sf-main.js` runs them first, then is the app's entry. */
export function withPlatformModules(entry: string, modules: WorkerModules): WorkerModules {
  const target = JSON.stringify(`./${entry}`);
  return {
    mainModule: "sf-main.js",
    modules: {
      ...modules.modules,
      // Imports run in order: the cache is gone before the app's first line.
      "sf-no-cache.js": NO_CACHE,
      "sf-run-context.js": RUN_CONTEXT,
      "sf-main.js": `import "./sf-no-cache.js";\nimport "./sf-run-context.js";\nexport * from ${target};\nexport { default } from ${target};\n`,
    },
  };
}

const decoder = new TextDecoder();

/** How a file of `worker/` is kept: text for code and JSON, base64 for the rest. */
type Stored = { js: string } | { text: string } | { json: string } | { bytes: string };

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

/**
 * The worker modules of a bundle whose files were already checked against its bundle.json (the
 * installer does): its digest, and its `worker/` files under their names without `worker/`.
 */
async function bundleCode(
  files: ReadonlyMap<string, Uint8Array>,
): Promise<{ digest: string; stored: string } | null> {
  const index = BundleSchema.safeParse(
    JSON.parse(decoder.decode(files.get(BUNDLE_INDEX) ?? new Uint8Array())),
  );
  if (!index.success || index.data.kind !== "app") return null;
  const modules: Record<string, Stored> = {};
  for (const file of index.data.files) {
    if (!file.path.startsWith("worker/")) continue;
    const bytes = files.get(file.path);
    if (bytes === undefined) return null;
    const name = file.path.slice("worker/".length);
    // A source map is for people reading a trace, never run: kept in the bundle, not in the
    // stored code, where its megabytes (as base64, then JSON, then bytes) ran an Org Host out of
    // memory while it installed.
    if (name.endsWith(".map")) continue;
    if (/\.m?js$/.test(name)) modules[name] = { js: decoder.decode(bytes) };
    else if (name.endsWith(".json")) modules[name] = { json: decoder.decode(bytes) };
    else if (/\.(txt|html|css|sql)$/.test(name)) modules[name] = { text: decoder.decode(bytes) };
    else modules[name] = { bytes: toBase64(bytes) };
  }
  const mainModule = index.data.entry.worker.slice("worker/".length);
  return {
    digest: await bundleDigest(index.data),
    stored: JSON.stringify({ mainModule, modules }),
  };
}

/** Keeps a version's modules by digest; the same digest is the same bytes, so once is enough. */
export async function keepCode(
  store: BackupStore,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<string | null> {
  const code = await bundleCode(files);
  if (code === null) return null;
  const key = codeKey(code.digest);
  if ((await store.get(key)) === null) await store.put(key, new TextEncoder().encode(code.stored));
  return code.digest;
}

/** A kept version's modules, as a Worker Loader takes them, behind the platform's own. */
export async function readCode(store: BackupStore, digest: string): Promise<WorkerModules> {
  const started = Date.now();
  const bytes = await store.get(codeKey(digest));
  if (bytes === null) throw new Error(`no code kept for ${digest}`);
  const fetched = Date.now();
  const kept = JSON.parse(decoder.decode(bytes)) as {
    mainModule: string;
    modules: Record<string, Stored>;
  };
  const modules: Record<string, WorkerModule> = {};
  for (const [name, m] of Object.entries(kept.modules)) {
    if ("js" in m) modules[name] = { js: m.js };
    else if ("text" in m) modules[name] = { text: m.text };
    else if ("json" in m) modules[name] = { json: JSON.parse(m.json) as unknown };
    else if (name.endsWith(".wasm")) modules[name] = { wasm: fromBase64(m.bytes) };
    else modules[name] = { data: fromBase64(m.bytes) };
  }
  // Where a cold start spends its time: the store's answer, then decoding what it gave.
  console.log(
    JSON.stringify({
      source: "platform",
      event: "app.code.read",
      digest,
      bytes: bytes.byteLength,
      storeMs: fetched - started,
      decodeMs: Date.now() - fetched,
    }),
  );
  return withPlatformModules(kept.mainModule, { mainModule: kept.mainModule, modules });
}

/**
 * The code of the version `digest` for the app host `host` (`<org>/<app>`), the way `SF_APP_CODE`
 * says. The loader keeps what it loaded by id, module variables included: the host is part of the
 * id, so that what an app keeps in memory stays in one Organization.
 */
export function appCode(
  env: CodeBindings,
  store: BackupStore | null,
  digest: string,
  host: string,
): AppCode {
  codeMode(env);
  if (env.SF_APP_NAMESPACE !== undefined && env.SF_APP_CODE === "namespace")
    return namespaceCode(env.SF_APP_NAMESPACE, scriptName(digest));
  if (env.SF_LOADER === undefined || store === null)
    throw new Error("SF_APP_CODE=loader needs SF_LOADER and a code store (SF_CODE_BUCKET)");
  // Namespace mode (above): Workers for Platforms has its own tail configuration.
  // The tail is the service binding `SF_APP_TAIL` (this worker's own `AppLogTail`): a real
  // Fetcher, from a Worker and from a Durable Object alike. A value taken from `ctx.exports`
  // is refused by the loader ("not of type 'Fetcher'") from a Durable Object, and from a Worker
  // when the member is detached before it is called (both proven on a test deployment).
  const tail = env.SF_APP_TAIL === undefined ? undefined : () => env.SF_APP_TAIL;
  return loadedCode(env.SF_LOADER, `app@${digest}@${host}`, () => readCode(store, digest), tail);
}
