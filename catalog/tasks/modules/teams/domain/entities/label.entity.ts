import { domainError, entity, z } from "@stackforge/sdk";

import { Color } from "../value-objects/color.vo.ts";

export const LabelFields = z.object({
  name: z.string().trim().min(1).max(40),
  color: Color,
  description: z.string().max(200),
});

const LabelSchema = z.object({
  id: z.string(),
  /** The team it belongs to; null: a label of the whole app, every team can use it. */
  teamId: z.string().nullable(),
  ...LabelFields.shape,
  /** A group holds labels of which an issue carries one at most (Type: Bug, Feature...). */
  isGroup: z.boolean(),
  parentId: z.string().nullable(),
  archivedAt: z.date().nullable(),
});

export type LabelRow = Readonly<z.output<typeof LabelSchema>>;

const make = (values: z.input<typeof LabelSchema>): LabelRow =>
  Object.freeze(LabelSchema.parse(values));

export const Label = entity("Label", LabelSchema, {
  edit(label, changes: Partial<z.input<typeof LabelFields>>): LabelRow {
    if (label.archivedAt) throw domainError("CONFLICT", "Restore the label before changing it.");
    return make({ ...label, ...changes });
  },
  /** Archived labels stay on the issues that carry them but are no longer offered. */
  archive(label, now: Date): LabelRow {
    return label.archivedAt ? label : make({ ...label, archivedAt: now });
  },
  restore(label): LabelRow {
    return make({ ...label, archivedAt: null });
  },
  /** Whether the label can go into this group: same team or app-wide group, not a group itself. */
  fitsIn(label, group: LabelRow): boolean {
    return (
      group.isGroup &&
      !label.isGroup &&
      group.archivedAt === null &&
      (group.teamId === null || group.teamId === label.teamId)
    );
  },
});
