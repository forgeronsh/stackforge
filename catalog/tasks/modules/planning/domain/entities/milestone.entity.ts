import { entity, z } from "@stackforge/sdk";

export const MilestoneFields = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  targetDate: z.iso.date().nullable(),
});

const MilestoneSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  ...MilestoneFields.shape,
  /** Order in the project, from 0. */
  position: z.int().min(0),
});

export type MilestoneRow = Readonly<z.output<typeof MilestoneSchema>>;

export const Milestone = entity("Milestone", MilestoneSchema, {
  edit(milestone, changes: Partial<z.input<typeof MilestoneFields>>): MilestoneRow {
    return Object.freeze(MilestoneSchema.parse({ ...milestone, ...changes }));
  },
});
