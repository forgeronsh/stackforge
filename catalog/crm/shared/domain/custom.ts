// The values of the fields that a manager adds to the deals, the companies and the people.
import { z } from "@stackforge/sdk";

const Value = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

/** As a record gives them, by the id of the field. */
export const CustomValues = z.record(z.string(), Value);
export type CustomValue = z.output<typeof Value>;

/** As an action takes them: those named only, and null empties one. */
export const CustomChange = z.record(z.string(), Value.nullable());
