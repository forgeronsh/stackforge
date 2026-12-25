import { action, domainError, z } from "@stackforge/sdk";

import { dayOf } from "../../../shared/days.ts";
import { Document, isEmpty } from "../domain/entities/document.entity.ts";

export const publishDocument = action(
  {
    name: "documents.publish",
    description:
      "Publish a document for the whole company: a text, a file already sent, or both. With must, everyone says that they read it.",
    access: "hr",
    input: z.object({
      name: Document.shape.name,
      text: Document.shape.text.default(""),
      fileKey: z.string().nullable().default(null),
      must: z.boolean().default(false),
    }),
    output: Document,
  },
  async (input, { documents, shelf, ids, clock }) => {
    if (isEmpty(input))
      throw domainError("CONFLICT", "Write the text of the document, or add a file.");
    if (input.fileKey !== null) await shelf.check(input.fileKey);
    return documents.insert({
      ...input,
      id: ids.next("do"),
      version: 1,
      publishedOn: dayOf(clock.now()),
      archived: false,
    });
  },
);
