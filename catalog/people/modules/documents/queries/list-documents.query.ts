import { query, z } from "@stackforge/sdk";

import type { DirectoryApi, PersonRow } from "../../directory/index.ts";
import { Document, readingId, type DocumentRow } from "../domain/entities/document.entity.ts";

export const listDocuments = query(
  {
    name: "documents.list",
    description:
      "The documents of the company, whether the person who asks read each one, and for HR who did not read it yet.",
    access: "read",
    input: z.object({}),
    output: z.object({
      /** How many people have to read, for HR. */
      readers: z.number().nullable(),
      documents: z.array(
        Document.omit({ fileKey: true, archived: true }).extend({
          file: z.boolean(),
          read: z.boolean(),
          missing: z.array(z.string()).nullable(),
        }),
      ),
    }),
  },
  async (_input, { documents, readings, audience, modules, person }) => {
    const hr = person.has("hr");
    const me = await (modules.directory as DirectoryApi).me();
    const rows: DocumentRow[] = await documents.list({
      where: { archived: false },
      orderBy: { publishedOn: "desc", id: "desc" },
      limit: 500,
    });
    const mine = new Set<string>();
    if (me !== null)
      for await (const { id } of readings.each({ where: { personId: me.id } })) mine.add(id);
    const list = [];
    for (const { fileKey, archived: _archived, ...row } of rows) {
      const missing: PersonRow[] | null = hr && row.must ? await audience.missing(row) : null;
      list.push({
        ...row,
        file: fileKey !== null,
        read: me !== null && mine.has(readingId(row, me.id)),
        missing: missing === null ? null : missing.map((p) => p.id),
      });
    }
    return { readers: hr ? (await audience.everyone()).length : null, documents: list };
  },
);
