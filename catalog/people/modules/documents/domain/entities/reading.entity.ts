import { entity, z } from "@stackforge/sdk";

/** Someone read a version of a document. Its id says all three. */
export const Reading = entity(
  "Reading",
  z.object({
    id: z.string(),
    documentId: z.string(),
    version: z.number().int().positive(),
    personId: z.string(),
    at: z.date(),
  }),
  {},
);
export type ReadingRow = Readonly<z.output<typeof Reading>>;
