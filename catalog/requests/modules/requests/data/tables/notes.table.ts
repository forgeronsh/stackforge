import { table } from "@stackforge/sdk";

import { Note } from "../../domain/entities/note.entity.ts";

export const notes = table("notes", {
  description: "The comments and the events under each request.",
  row: Note,
  people: { byId: "mention" },
  indexes: [["requestId", "at"]],
});
