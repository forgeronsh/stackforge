import { entity, z } from "@stackforge/sdk";

export const LABEL_COLORS = ["gray", "blue", "green", "amber", "orange", "red", "violet"] as const;

const LabelSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(40),
  color: z.enum(LABEL_COLORS),
});

export type LabelRow = Readonly<z.output<typeof LabelSchema>>;

export const Label = entity("Label", LabelSchema, {
  /** Whether two labels read the same to a person. */
  sameName: (label, name: string): boolean =>
    label.name.toLowerCase() === name.trim().toLowerCase(),
});
