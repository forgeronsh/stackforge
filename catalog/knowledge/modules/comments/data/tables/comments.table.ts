import { one, table } from "@stackforge/sdk";

import { commentablePage, editorOfPlace, readablePage } from "../../../../shared/access.ts";
import { Comment } from "../../domain/entities/comment.entity.ts";

export const comments = table(
  "comments",
  {
    description: "The comments of the pages, their answers, and the words each is about.",
    row: Comment,
    indexes: [["pageId", "at"]],
    relations: {
      page: one("pages", { by: "pageId", onDelete: "cascade" }),
      thread: one("comments", { by: "threadId", onDelete: "cascade" }),
    },
  },
  {
    read: ({ person }) => ({ page: readablePage(person) }),
    // Whoever comments a page also settles a thread. Its words belong to its author (policy).
    write: ({ person }) => ({ page: commentablePage(person) }),
    insert: ({ person }) => ({ authorId: person.id, page: commentablePage(person) }),
    delete: ({ person }) => ({ OR: [{ authorId: person.id }, { page: editorOfPlace(person) }] }),
  },
);
