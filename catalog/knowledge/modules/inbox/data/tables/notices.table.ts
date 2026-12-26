import { one, table } from "@stackforge/sdk";

import { readablePage } from "../../../../shared/access.ts";
import { Notice } from "../../domain/entities/notice.entity.ts";

export const notices = table(
  "notices",
  {
    description: "What others did that concerns a person: they say when it is done.",
    row: Notice,
    indexes: [["personId", "doneAt", "at"]],
    relations: { page: one("pages", { by: "pageId", onDelete: "cascade" }) },
  },
  {
    read: ({ person }) => ({ personId: person.id, page: readablePage(person) }),
    // What a person does reaches others: the service `deliver` chooses who.
    insert: ({ person }) => ({ OR: [{ actorId: person.id }, { personId: person.id }] }),
  },
);
