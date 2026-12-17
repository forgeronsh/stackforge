import { entity, z } from "@stackforge/sdk";

/** One line of an issue's history: who did what, and the fields that moved. */
const HistoryEntrySchema = z.object({
  id: z.string(),
  issueId: z.string(),
  actorId: z.string(),
  at: z.date(),
  kind: z.enum([
    "created",
    "updated",
    "moved",
    "archived",
    "unarchived",
    "trashed",
    "restored",
    "related",
    "unrelated",
    "duplicate",
  ]),
  changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })),
});

export type HistoryEntryRow = Readonly<z.output<typeof HistoryEntrySchema>>;

export const HistoryEntry = entity("HistoryEntry", HistoryEntrySchema);
