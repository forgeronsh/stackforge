/**
 * What Forgeron Cloud loads beside its apps to write their PDFs, alone in its isolate: the memory a
 * long document takes is not the platform's. It is bundled by `bun run wasm-modules`, and reaches
 * nothing.
 */
import { documentEngine } from "./engine.ts";

declare const WebAssembly: {
  instantiate(module: unknown): Promise<{ exports: unknown }>;
};

/** The worker over `module`: the call in the body, the length of its JSON in a header. */
export function serve(module: unknown) {
  const write = documentEngine(async () => (await WebAssembly.instantiate(module)).exports);
  return {
    async fetch(request: Request): Promise<Response> {
      const json = Number(request.headers.get("x-json"));
      const answer = await write({ json, bytes: new Uint8Array(await request.arrayBuffer()) });
      if ("refused" in answer) return Response.json(answer, { status: 422 });
      return new Response(answer as Uint8Array<ArrayBuffer>);
    },
  };
}
