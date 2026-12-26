import { entity, z } from "@stackforge/sdk";

/** A document of the company: a text, a file, or both. */
export const Document = entity(
  "Document",
  z.object({
    id: z.string(),
    name: z.string().trim().min(1).max(160),
    text: z.string().trim().max(20_000),
    fileKey: z.string().nullable(),
    /** Everyone must say that they read it, again at each version. */
    must: z.boolean(),
    version: z.number().int().positive(),
    publishedOn: z.string(),
    archived: z.boolean(),
  }),
  {},
);
export type DocumentRow = Readonly<z.output<typeof Document>>;

/** A document has a text or a file. */
export const isEmpty = ({ text, fileKey }: Pick<DocumentRow, "text" | "fileKey">): boolean =>
  text === "" && fileKey === null;

export const readingId = (document: Pick<DocumentRow, "id" | "version">, personId: string) =>
  `${document.id}:${document.version}:${personId}`;

/** Where an upload waits until a document or a paper takes it. */
export const UPLOADS = "documents/";
