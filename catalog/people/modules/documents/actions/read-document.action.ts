import { action, domainError, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { readingId, type DocumentRow } from "../domain/entities/document.entity.ts";

export const readDocument = action(
  {
    name: "documents.read",
    description: "Say that one read a document, in its version of today. HR sees it.",
    access: "write",
    // A person says it for themselves, not an assistant for them.
    interfaces: ["web"],
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { documents, readings, modules, clock }) => {
    const document: DocumentRow = await documents.get(id);
    const me = await (modules.directory as DirectoryApi).me();
    if (me === null)
      throw domainError("CONFLICT", "You are not in the directory yet: ask HR to add you.");
    const key = readingId(document, me.id);
    if ((await readings.find(key)) === null)
      await readings.insert({
        id: key,
        documentId: id,
        version: document.version,
        personId: me.id,
        at: clock.now(),
      });
    return { id };
  },
);
