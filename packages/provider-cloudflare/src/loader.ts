/** A Worker Loader (Dynamic Workers): it runs code given as modules, in an isolate of its own. */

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

/** The binding, as far as the platform uses it. */
export interface Loader {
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
}
