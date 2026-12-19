// A Worker cannot compile WebAssembly at run time, so it has no QuickJS of its own: its host
// imports the `.wasm` as a module and gives the sandbox the loaded QuickJS (`useSandbox`).
export default undefined;
