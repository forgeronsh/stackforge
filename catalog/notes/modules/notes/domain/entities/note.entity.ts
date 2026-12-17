import { domainError, entity, z } from "@stackforge/sdk";

import { Tag } from "../value-objects/tag.vo.ts";

/** Days a note stays in the trash before the nightly job deletes it. */
export const TRASH_DAYS = 30;

const DAY_MS = 86_400_000;

export const Visibility = z.enum(["team", "private"]);

export const NoteFields = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().max(20_000),
  tags: z.array(Tag).max(10),
  /** team: everyone with access to the app reads it. private: only its author. */
  visibility: Visibility,
});

export type NoteChanges = Partial<z.input<typeof NoteFields>>;

const NoteSchema = z.object({
  id: z.string(),
  authorId: z.string(),
  ...NoteFields.shape,
  pinned: z.boolean(),
  trashedAt: z.date().nullable(),
});

export type NoteRow = Readonly<z.output<typeof NoteSchema>>;

const make = (values: z.input<typeof NoteSchema>): NoteRow =>
  Object.freeze(NoteSchema.parse(values));

export const Note = entity("Note", NoteSchema, {
  /** The note with new fields; a note in the trash cannot change. */
  edit(note, changes: NoteChanges): NoteRow {
    if (note.trashedAt) throw domainError("CONFLICT", "Restore the note before changing it.");
    const next = make({ ...note, ...changes });
    return make({ ...next, tags: Tag.unique("", next.tags) });
  },
  pin(note, pinned: boolean): NoteRow {
    if (note.trashedAt) throw domainError("CONFLICT", "A note in the trash cannot be pinned.");
    return make({ ...note, pinned });
  },
  /** Into the trash, unpinned. Trashing it again changes nothing. */
  trash(note, now: Date): NoteRow {
    if (note.trashedAt) return note;
    return make({ ...note, pinned: false, trashedAt: now });
  },
  restore(note): NoteRow {
    if (!note.trashedAt) throw domainError("CONFLICT", "The note is not in the trash.");
    return make({ ...note, trashedAt: null });
  },
  /** In the trash for TRASH_DAYS days or more. */
  isExpired(note, now: Date): boolean {
    return (
      note.trashedAt !== null && now.getTime() - note.trashedAt.getTime() >= TRASH_DAYS * DAY_MS
    );
  },
});
