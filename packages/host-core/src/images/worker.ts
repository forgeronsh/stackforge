/**
 * What Forgeron Cloud loads beside its apps to work on pictures, alone in its isolate: the memory
 * a photo takes is not the platform's. It is bundled by `bun run wasm-modules`, and reaches nothing.
 */
import { pictureEngine, type PictureAsk } from "./engine.ts";

declare const WebAssembly: {
  instantiate(module: unknown): Promise<{ exports: unknown }>;
};

/** The worker over `module`: the picture in the body, its size and what is asked in the headers. */
export function serve(module: unknown) {
  const resize = pictureEngine(
    async () => (await WebAssembly.instantiate(module)).exports as never,
  );
  return {
    async fetch(request: Request): Promise<Response> {
      const ask = JSON.parse(request.headers.get("x-ask") ?? "{}") as PictureAsk;
      const size = Number(request.headers.get("x-size"));
      const body = request.body as unknown as AsyncIterable<Uint8Array>;
      const answer = await resize(size, body, ask);
      if ("refused" in answer) return Response.json(answer, { status: 422 });
      return new Response(answer.bytes as Uint8Array<ArrayBuffer>, {
        headers: {
          "content-type": answer.contentType,
          "x-width": String(answer.width),
          "x-height": String(answer.height),
        },
      });
    },
  };
}
