import { table } from "@stackforge/sdk";

import { Document } from "../../domain/entities/document.entity.ts";

export const documents = table(
  "documents",
  { description: "The documents of the company.", row: Document, history: true },
  {
    read: ({ person }) => person.has("hr") || { archived: false },
    write: ({ person }) => person.has("hr"),
  },
);
