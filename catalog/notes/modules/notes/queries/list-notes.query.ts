import { query, z } from "@stackforge/sdk";

import { Note, type NoteRow } from "../domain/entities/note.entity.ts";
import { Tag } from "../domain/value-objects/tag.vo.ts";

export const listNotes = query(
  {
    name: "notes.list",
    description:
      "List the notes the person can read, pinned first then the last changed. Filter by tag, or search the title and text (the best first, typing mistakes allowed); trash: true lists the trash.",
    access: "read",
    input: z.object({
      tag: Tag.optional(),
      search: z.string().trim().min(1).max(100).optional(),
      trash: z.boolean().default(false),
      limit: z.int().min(1).max(200).default(50),
    }),
    output: z.array(Note),
  },
  async ({ tag, search, trash, limit }, { notes, person }) => {
    const where = {
      trashedAt: trash ? { ne: null } : null,
      OR: [{ visibility: "team" }, { authorId: person.id }],
      ...(tag === undefined ? {} : { tags: { has: tag } }),
    };
    if (search !== undefined)
      return (await notes.search(search, { where, limit: Math.min(limit, 100) })).map(
        (r: { row: NoteRow }) => r.row,
      );
    return notes.list({
      where,
      orderBy: { pinned: "desc", updatedAt: "desc", id: "desc" },
      limit,
    });
  },
);
