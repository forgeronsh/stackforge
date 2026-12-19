// The sandbox: QuickJS compiled to WebAssembly (quickjs-emscripten, MIT; the single-file variant,
// so that the WebAssembly travels inside whatever bundles this package), one fresh context per run.
// Adapted from edicia-sh/odoomcp (src/codemode/sandbox.ts), where the same design serves Odoo.
//
// The guest has no ambient authority, by construction: a QuickJS context only has the ECMAScript
// built-ins. No fetch, no require, no process, no file system, no timers. The one door out is a
// host function (`__host`) that the caller decides about. CPU is bounded by an interrupt handler,
// memory and stack by the runtime limits, wall time by a deadline that also covers host awaits.
import variant from "#variant";
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";

export interface SandboxLimits {
  /** Wall-clock limit of the whole run, host calls included (ms). */
  timeoutMs: number;
  memoryBytes: number;
  stackBytes: number;
  /** Host calls allowed in one run. */
  maxHostCalls: number;
  /** Characters kept from `console.log`; the rest is dropped. */
  maxLogChars: number;
  /** The largest JSON the host hands back to the script, in characters. */
  maxHostResultChars: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 30_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  maxHostCalls: 100,
  maxLogChars: 8_000,
  maxHostResultChars: 2_000_000,
};

export interface SandboxRun {
  /** What the script returned, as JSON; absent when it returned nothing. */
  result?: unknown;
  /** Why the run failed: the script threw, a limit was hit. */
  error?: string;
  logs: string[];
}

/** The host side of `<namespace>.a.b(...args)`: the dotted path and the arguments. */
type HostFunction = (path: string, args: unknown[]) => Promise<unknown>;

export interface SandboxOptions {
  /** The script: an async arrow function, such as `async () => 1 + 1`. */
  code: string;
  /** Plain JSON values set as globals (`catalog`...). */
  globals?: Record<string, unknown>;
  /** Code run before the script, after the globals (helpers written in JavaScript). */
  prelude?: string;
  /** The global through which the script reaches the host (`apps`). */
  namespace?: string;
  /** The door to the host; without it the script has no way out at all. */
  host?: HostFunction;
  limits?: Partial<SandboxLimits>;
}

let module: Promise<QuickJSWASMModule> | undefined;

/**
 * Puts the QuickJS of the host in place of the default one. A Worker cannot compile WebAssembly
 * at run time: it imports the `.wasm` file as a module, makes the variant with it
 * (`newVariant(wasmfile, { wasmModule })`) and gives the loaded module here before any run.
 */
export function useSandbox(loaded: Promise<QuickJSWASMModule> | QuickJSWASMModule): void {
  module = Promise.resolve(loaded);
}

/** Loads QuickJS once per process (about 25 ms); later runs only make a context. */
export function loadSandbox(): Promise<QuickJSWASMModule> {
  const given: unknown = variant;
  if (module === undefined && given === undefined)
    return Promise.reject(new Error("No QuickJS in this host: give one with useSandbox first."));
  module ??= newQuickJSWASMModuleFromVariant(variant);
  return module;
}

// In the guest, `<namespace>.a.b(...args)` becomes one `__host("a.b", jsonArgs)` call, whatever
// the depth of the path. The host decides which paths exist.
const door = (namespace: string): string => `
(() => {
  const host = globalThis.__host;
  delete globalThis.__host;
  const make = (path) =>
    new Proxy(function () {}, {
      get: (_, key) => (typeof key === "string" && key !== "then" ? make(path.concat(key)) : undefined),
      apply: (_, __, args) =>
        host(path.join("."), JSON.stringify(args)).then((s) => (s === "" ? undefined : JSON.parse(s))),
    });
  globalThis[${JSON.stringify(namespace)}] = make([]);
})();
`;

/** Runs a script in a fresh QuickJS context and gives what it returned, or why it failed. */
export async function runInSandbox(options: SandboxOptions): Promise<SandboxRun> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const quickjs = await loadSandbox();
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(limits.stackBytes);
  const deadline = Date.now() + limits.timeoutMs;
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  const context = runtime.newContext();
  const logs: string[] = [];
  let logChars = 0;
  let hostCalls = 0;
  let closed = false;
  const open = new Set<{ dispose: () => void }>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pump = () => {
    if (!closed) runtime.executePendingJobs();
  };

  try {
    const consoleObject = context.newObject();
    const log = context.newFunction("log", (...args) => {
      const line = args
        .map((a) => {
          const v = context.dump(a);
          return typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
        })
        .join(" ");
      if (logChars < limits.maxLogChars) {
        logs.push(line.slice(0, limits.maxLogChars - logChars));
        logChars += line.length;
      }
    });
    for (const name of ["log", "info", "warn", "error"]) context.setProp(consoleObject, name, log);
    context.setProp(context.global, "console", consoleObject);
    log.dispose();
    consoleObject.dispose();

    for (const [name, value] of Object.entries(options.globals ?? {})) {
      const text = context.newString(JSON.stringify(value));
      context.setProp(context.global, "__json", text);
      text.dispose();
      context
        .unwrapResult(
          context.evalCode(
            `globalThis[${JSON.stringify(name)}] = JSON.parse(globalThis.__json); delete globalThis.__json;`,
          ),
        )
        .dispose();
    }

    if (options.host) {
      const host = options.host;
      const fn = context.newFunction("__host", (pathHandle, argsHandle) => {
        const deferred = context.newPromise();
        open.add(deferred);
        void deferred.settled.then(() => {
          open.delete(deferred);
          pump();
        });
        const path = context.getString(pathHandle);
        const argsText = context.getString(argsHandle);
        if (++hostCalls > limits.maxHostCalls) {
          const error = context.newError(
            `Too many calls: at most ${limits.maxHostCalls} in one script. Filter in fewer calls.`,
          );
          deferred.reject(error);
          error.dispose();
          return deferred.handle;
        }
        void (async () => {
          const result = await host(path, JSON.parse(argsText) as unknown[]);
          const text = result === undefined ? "" : (JSON.stringify(result) ?? "");
          if (text.length > limits.maxHostResultChars)
            throw new Error(
              `The answer is too large for the script (${text.length} characters): ask for less (filters, limit).`,
            );
          return text;
        })().then(
          (text) => {
            if (closed) return;
            const handle = context.newString(text);
            deferred.resolve(handle);
            handle.dispose();
          },
          (error: unknown) => {
            if (closed) return;
            const handle = context.newError({
              name: error instanceof Error ? error.name : "Error",
              message: error instanceof Error ? error.message : String(error),
            });
            // An app's refusal keeps its code (`NOT_FOUND`, `FORBIDDEN`...) for the script to test.
            if (error instanceof Error && "code" in error && typeof error.code === "string") {
              const code = context.newString(error.code);
              context.setProp(handle, "code", code);
              code.dispose();
            }
            deferred.reject(handle);
            handle.dispose();
          },
        );
        return deferred.handle;
      });
      context.setProp(context.global, "__host", fn);
      fn.dispose();
      context.unwrapResult(context.evalCode(door(options.namespace ?? "api"))).dispose();
    }
    if (options.prelude) context.unwrapResult(context.evalCode(options.prelude)).dispose();

    const started = context.evalCode(`(${options.code})()`);
    if (started.error) return { error: formatError(context, started.error), logs };
    const promise = started.value;
    const settled = context.resolvePromise(promise).then(
      (r): SandboxRun => {
        if (r.error) return { error: formatError(context, r.error), logs };
        const value = context.dump(r.value) as unknown;
        r.value.dispose();
        return { ...(value === undefined ? {} : { result: value }), logs };
      },
      (error: unknown): SandboxRun => ({ error: interrupted(error, limits), logs }),
    );
    runtime.executePendingJobs();
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - Date.now()));
    });
    const outcome = await Promise.race([settled, timeout]);
    promise.dispose();
    if (outcome === "timeout")
      return { error: `Time out (${limits.timeoutMs / 1000} s): the script was stopped.`, logs };
    return outcome;
  } catch (error) {
    return { error: interrupted(error, limits), logs };
  } finally {
    if (timer) clearTimeout(timer);
    // A host call still in flight cannot be cancelled: its late answer is dropped.
    closed = true;
    for (const d of open) d.dispose();
    context.dispose();
    runtime.dispose();
  }
}

function interrupted(error: unknown, limits: SandboxLimits): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/interrupted/i.test(text))
    return `Time out (${limits.timeoutMs / 1000} s): the script was stopped.`;
  return text;
}

function formatError(context: QuickJSContext, handle: QuickJSHandle): string {
  const value = context.dump(handle) as unknown;
  handle.dispose();
  if (value && typeof value === "object") {
    const { name, message } = value as { name?: string; message?: string };
    if (name === "InternalError" && message === "interrupted")
      return "Time out: the script was stopped.";
    if (name === "InternalError" && message === "out of memory")
      return "Out of memory: the script was stopped.";
    return `${name ?? "Error"}: ${message ?? JSON.stringify(value)}`;
  }
  return String(value);
}
