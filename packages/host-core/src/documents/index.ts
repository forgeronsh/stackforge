import { packedModule } from "../wasm.ts";
import {
  documentCall,
  documentEngine,
  type DocumentAsk,
  type DocumentFiles,
  type DocumentRefusal,
} from "./engine.ts";
import { DIGEST, MODULE, WORKER } from "./module.ts";

export type { DocumentAsk, DocumentFiles, DocumentRefusal } from "./engine.ts";

declare const WebAssembly: {
  instantiate(bytes: ArrayBuffer): Promise<{ instance: { exports: unknown } }>;
};

const here = documentEngine(
  async () => (await WebAssembly.instantiate(await packedModule(MODULE))).instance.exports,
);

/** Writes a PDF in this very process: for the tests of an app. */
export const writeHere = (
  ask: DocumentAsk,
  files: DocumentFiles,
): Promise<Uint8Array | DocumentRefusal> => here(documentCall(ask, files));

/** The worker of the engine, for a Worker Loader; the id changes with what it runs. */
export const documentWorker = {
  id: `documents@${DIGEST}`,
  modules: async () => ({
    mainModule: "main.js",
    modules: {
      "main.js": `import module from "sf_pdf.wasm";
import { serve } from "worker.js";
export default serve(module);`,
      "worker.js": WORKER,
      "sf_pdf.wasm": { wasm: await packedModule(MODULE) },
    },
  }),
};

/** Asks the worker of the engine. */
export async function writeThere(
  worker: { fetch(request: Request): Promise<Response> },
  ask: DocumentAsk,
  files: DocumentFiles,
): Promise<Uint8Array | DocumentRefusal> {
  const { json, bytes } = documentCall(ask, files);
  const answer = await worker.fetch(
    new Request("https://documents.internal/", {
      method: "POST",
      headers: { "x-json": String(json) },
      body: bytes,
    }),
  );
  if (answer.status === 422) return (await answer.json()) as DocumentRefusal;
  if (!answer.ok) throw new Error(`the document worker answered ${answer.status}`);
  return new Uint8Array(await answer.arrayBuffer());
}
