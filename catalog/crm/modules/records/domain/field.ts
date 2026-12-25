// A field that a manager added to a kind of record.
import { z } from "@stackforge/sdk";

export const FieldShape = z.object({
  id: z.string(),
  label: z.string().trim().min(1).max(100),
  type: z.enum(["text", "number", "boolean", "date", "choice", "person", "url"]),
  options: z.array(z.string()).optional(),
});
export type FieldValue = z.output<typeof FieldShape>;
