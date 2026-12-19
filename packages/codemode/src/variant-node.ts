// The QuickJS a process of Node or Bun loads by itself: the single-file variant, whose WebAssembly
// travels inside the script. A Worker gets `variant-none.ts` instead (package.json `imports`).
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";

export default variant;
