/**
 * The QuickJS of code mode in the platform Worker. A Worker cannot compile WebAssembly at run
 * time, so the `.wasm` is imported as a module (wrangler bundles it, workerd compiles it when the
 * Worker starts) and made into the variant that the sandbox of `@stackforge/codemode` runs on.
 * About 10 ms to start and 503 KB of wasm (`@jitl/quickjs-wasmfile-release-sync`, MIT).
 */
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";
import wasmModule from "@jitl/quickjs-wasmfile-release-sync/wasm";
import { useSandbox } from "@stackforge/codemode";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";

let ready = false;

/** Gives the sandbox this Worker's QuickJS: once, before the first script. */
export function useWorkerQuickJS(): void {
  if (ready) return;
  ready = true;
  useSandbox(newQuickJSWASMModuleFromVariant(newVariant(baseVariant, { wasmModule })));
}
