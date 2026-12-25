import { action, domainError, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import { Document, isEmpty, type DocumentRow } from "../domain/entities/document.entity.ts";

export const updateDocument = action(
  {
    name: "documents.update",
    description:
      "Change a document of the company, or archive it. A new text or a new file makes a new version, which everyone reads again when it must be read.",
    access: "hr",
    input: z.object({
      id: z.string(),
      name: Document.shape.name.optional(),
      text: Document.shape.text.optional(),
      fileKey: z.string().nullable().optional(),
      must: z.boolean().optional(),
      archived: z.boolean().optional(),
    }),
    output: Document,
  },
  async ({ id, ...changes }, { documents, shelf, clock }) => {
    const before: DocumentRow = await documents.get(id);
    const after: DocumentRow = { ...before, ...changes };
    if (isEmpty(after)) throw domainError("CONFLICT", "A document has a text or a file.");
    if (after.fileKey !== null && after.fileKey !== before.fileKey)
      await shelf.check(after.fileKey);
    const same = after.text === before.text && after.fileKey === before.fileKey;
    return documents.save(
      same ? after : { ...after, version: before.version + 1, publishedOn: dayOf(clock.now()) },
    );
  },
);
