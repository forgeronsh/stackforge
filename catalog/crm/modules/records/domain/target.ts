// What an action or a page is about: a deal, a company or a person.
import { z } from "@stackforge/sdk";

export const Target = z.object({ kind: z.enum(["deal", "company", "person"]), id: z.string() });
export type TargetValue = z.output<typeof Target>;

/** The three kinds of records, as the tables name them. */
export const RecordKind = z.enum(["deals", "companies", "people"]);
