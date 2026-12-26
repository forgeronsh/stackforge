import { fromBase64 } from "./bytes.ts";

/** A WebAssembly module that `bun run wasm-modules` packed: gzip, in base64. */
export async function packedModule(packed: string): Promise<ArrayBuffer> {
  const bytes = new Blob([fromBase64(packed) as Uint8Array<ArrayBuffer>]).stream();
  return new Response(bytes.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
