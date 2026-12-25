import { on, trigger } from "@stackforge/sdk";

import { Note, type NoteRow } from "../domain/entities/note.entity.ts";

/**
 * Every night, deletes the notes trashed 30 days ago or more. Each deletion is a durable step:
 * if the host stops halfway, the retry skips the notes already deleted.
 */
export const emptyTrash = trigger(
  {
    name: "empty-trash",
    on: on.cron("0 3 * * *", { timezone: "Europe/Paris" }),
    description: "Delete the notes trashed for 30 days or more.",
  },
  async ({ step, scheduledAt }, { db, notes, logger }) => {
    const expired = await step("find", async () => {
      const trashed = (await db
        .selectFrom("notes")
        .select(["id", "trashedAt"])
        .where("trashedAt", "is not", null)
        .execute()) as Pick<NoteRow, "id" | "trashedAt">[];
      return trashed
        .filter((note) =>
          Note.isExpired({ ...note, trashedAt: new Date(note.trashedAt!) } as NoteRow, scheduledAt),
        )
        .map((note) => note.id);
    });
    for (const id of expired) {
      await step(`delete-${id}`, () => notes.delete(id));
    }
    logger.info("trash emptied", { deleted: expired.length });
  },
);
