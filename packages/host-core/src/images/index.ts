import { fromBase64 } from "../bytes.ts";
import { pictureEngine, type Picture, type PictureAsk, type PictureRefusal } from "./engine.ts";
import { DIGEST, MODULE, WORKER } from "./module.ts";

export type { Picture, PictureAsk, PictureRefusal } from "./engine.ts";

declare const WebAssembly: {
  instantiate(bytes: ArrayBuffer): Promise<{ instance: { exports: unknown } }>;
};

/** The WebAssembly module of the engine. */
async function moduleBytes(): Promise<ArrayBuffer> {
  const packed = new Blob([fromBase64(MODULE) as Uint8Array<ArrayBuffer>]).stream();
  return new Response(packed.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

const here = pictureEngine(
  async () => (await WebAssembly.instantiate(await moduleBytes())).instance.exports,
);

/** Makes a picture smaller in this very process: for the tests of an app. */
export function resizeHere(bytes: Uint8Array, ask: PictureAsk): Promise<Picture | PictureRefusal> {
  async function* body() {
    yield bytes;
  }
  return here(bytes.length, body(), ask);
}

/** The worker of the engine, for a Worker Loader; the id changes with what it runs. */
export const pictureWorker = {
  id: `pictures@${DIGEST}`,
  modules: async () => ({
    mainModule: "main.js",
    modules: {
      "main.js": `import module from "sf_image.wasm";
import { serve } from "worker.js";
export default serve(module);`,
      "worker.js": WORKER,
      "sf_image.wasm": { wasm: await moduleBytes() },
    },
  }),
};

/** Asks the worker of the engine, given the picture as it is read. */
export async function resizeThere(
  worker: { fetch(request: Request): Promise<Response> },
  size: number,
  body: ReadableStream<Uint8Array> | Uint8Array,
  ask: PictureAsk,
): Promise<Picture | PictureRefusal> {
  const answer = await worker.fetch(
    new Request("https://pictures.internal/", {
      method: "POST",
      headers: { "x-ask": JSON.stringify(ask), "x-size": String(size) },
      body: body as Uint8Array<ArrayBuffer>,
    }),
  );
  if (answer.status === 422) return (await answer.json()) as PictureRefusal;
  if (!answer.ok) throw new Error(`the picture worker answered ${answer.status}`);
  return {
    bytes: new Uint8Array(await answer.arrayBuffer()),
    width: Number(answer.headers.get("x-width")),
    height: Number(answer.headers.get("x-height")),
    contentType: answer.headers.get("content-type") ?? "",
  };
}
