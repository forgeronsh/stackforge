import { one, table } from "@stackforge/sdk";

import { Reading } from "../../domain/entities/reading.entity.ts";

export const readings = table(
  "readings",
  {
    description: "Who read which version of a document.",
    row: Reading,
    indexes: [["documentId", "version"]],
    relations: {
      document: one("documents", { by: "documentId", onDelete: "cascade" }),
      person: one("people", { by: "personId", onDelete: "cascade" }),
    },
  },
  {
    read: ({ person }) => person.has("hr") || { person: { memberId: person.id } },
    // HR sees who read, and never says it for them.
    write: ({ person }) => ({ person: { memberId: person.id } }),
  },
);
