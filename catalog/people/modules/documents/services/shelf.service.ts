// The files behind the documents.
import { domainError, service, type Context } from "@stackforge/sdk";

import { UPLOADS } from "../domain/entities/document.entity.ts";

export const shelf = service("shelf", ({ files }: Context) => ({
  /** Refuses a file that did not arrive, or that is not a document's. */
  check: async (fileKey: string): Promise<void> => {
    if (!fileKey.startsWith(UPLOADS) || (await files.head(fileKey)) === null)
      throw domainError("NOT_FOUND", "This file did not arrive: send it again.");
  },
  open: async (fileKey: string | null, name: string): Promise<{ url: string }> => {
    const file = fileKey === null ? null : await files.head(fileKey);
    if (fileKey === null || file === null)
      throw domainError("NOT_FOUND", "There is no file to open.");
    const end = { "image/png": ".png", "image/jpeg": ".jpg" }[file.contentType ?? ""] ?? ".pdf";
    return { url: (await files.url(fileKey, { filename: `${name}${end}` })).url };
  },
}));
