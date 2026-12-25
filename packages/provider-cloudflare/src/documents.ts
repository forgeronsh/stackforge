/**
 * The PDFs of the apps (`blob.pdf`), written by a worker of ours, alone in its isolate: a document of
 * thousands of lines takes tens of megabytes of memory.
 */
import type { HostDeps } from "@stackforge/host-core";
import { documentWorker, writeThere } from "@stackforge/host-core/documents";

import { engineOf, type Loader } from "./loader.ts";

/** What the host of an app asks; without a loader, it writes no PDF. */
export const documents = (loader: Loader | undefined): Pick<HostDeps, "document"> =>
  loader === undefined
    ? {}
    : { document: (ask, files) => writeThere(engineOf(loader, documentWorker), ask, files) };

/** Writes a small PDF in the engine, for the smoke test after a deploy: what is wrong, or null. */
export async function tryDocument(loader: Loader | undefined): Promise<string | null> {
  const write = documents(loader).document;
  if (write === undefined) return null;
  const pdf = await write(
    {
      html: "<h1>Smoke</h1>",
      size: "A4",
      landscape: false,
      margin: 15,
      archive: false,
      at: 0,
      attachments: [],
    },
    { images: [], fonts: [] },
  );
  if (!(pdf instanceof Uint8Array)) return `The PDF engine refused: ${pdf.message}`;
  return new TextDecoder().decode(pdf.subarray(0, 5)) === "%PDF-" ? null : "The PDF is not one.";
}
