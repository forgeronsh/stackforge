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
