import { query, z } from "@stackforge/sdk";

import { FieldShape, type FieldValue } from "../domain/field.ts";

export const listFields = query(
  {
    name: "records.fields",
    description:
      "The fields that the managers added to the deals, the companies and the people. Records hold their values in custom, by the id of the field.",
    access: "read",
    input: z.object({}),
    output: z.object({
      deals: z.array(FieldShape),
      companies: z.array(FieldShape),
      people: z.array(FieldShape),
    }),
  },
  async (_input, { deals, companies, people }) => {
    const [d, c, p] = await Promise.all([
      deals.fields.list(),
      companies.fields.list(),
      people.fields.list(),
    ]);
    return { deals: d as FieldValue[], companies: c as FieldValue[], people: p as FieldValue[] };
  },
);
