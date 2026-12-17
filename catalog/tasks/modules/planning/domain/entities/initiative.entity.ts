import { domainError, entity, z } from "@stackforge/sdk";

export const InitiativeFields = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(20_000),
  ownerId: z.string().nullable(),
  status: z.enum(["planned", "active", "completed"]),
  targetDate: z.iso.date().nullable(),
});

/** A company goal that gathers projects: "Open the Lyon depot", "Halve refund delays". */
const InitiativeSchema = z.object({
  id: z.string(),
  ...InitiativeFields.shape,
  archivedAt: z.date().nullable(),
});

export type InitiativeRow = Readonly<z.output<typeof InitiativeSchema>>;

export const Initiative = entity("Initiative", InitiativeSchema, {
  edit(initiative, changes: Partial<z.input<typeof InitiativeFields>>): InitiativeRow {
    if (initiative.archivedAt)
      throw domainError("CONFLICT", "Restore the initiative before changing it.");
    return Object.freeze(InitiativeSchema.parse({ ...initiative, ...changes }));
  },
  archive(initiative, now: Date): InitiativeRow {
    return Object.freeze(
      InitiativeSchema.parse({ ...initiative, archivedAt: initiative.archivedAt ?? now }),
    );
  },
});
