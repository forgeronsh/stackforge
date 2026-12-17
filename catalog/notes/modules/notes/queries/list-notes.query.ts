import { query, z } from "@stackforge/sdk";

import { Note } from "../domain/entities/note.entity.ts";
import { Tag } from "../domain/value-objects/tag.vo.ts";

export const listNotes = query(
  {
    name: "notes.list",
    description:
      "List the notes the person can read, pinned first then the last changed. Filter by tag or by words of the title or text; trash: true lists the trash.",
    access: "read",
    input: z.object({
      tag: Tag.optional(),
      search: z.string().trim().min(1).max(100).optional(),
      trash: z.boolean().default(false),
      limit: z.int().min(1).max(200).default(50),
    }),
    output: z.array(Note),
  },
  ({ tag, search, trash, limit }, { db, person }) =>
    db
      .selectFrom("notes")
      .selectAll()
      .where("trashedAt", trash ? "is not" : "is", null)
      .where((eb) => eb.or([eb("visibility", "=", "team"), eb("authorId", "=", person.id)]))
      // Tags are a JSON array of checked words ([a-z0-9-]), so the quoted tag is enough.
      .$if(tag !== undefined, (q) => q.where("tags", "like", `%"${tag}"%`))
      .$if(search !== undefined, (q) =>
        q.where((eb) => {
          const words = search!.toLowerCase();
          const has = (column: string) =>
            eb(eb.fn("instr", [eb.fn("lower", [eb.ref(column)]), eb.val(words)]), ">", 0);
          return eb.or([has("title"), has("body")]);
        }),
      )
      .orderBy("pinned", "desc")
      .orderBy("updatedAt", "desc")
      .orderBy("id", "desc")
      .limit(limit)
      .execute(),
);
