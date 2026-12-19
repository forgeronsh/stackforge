// The `.wasm` of QuickJS, imported as a module: a Worker's bundler makes it a `WebAssembly.Module`.
declare module "@jitl/quickjs-wasmfile-release-sync/wasm" {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}
