import { query, z } from "@stackforge/sdk";

import { Rule } from "../domain/entities/rule.entity.ts";

export const listRules = query(
  {
    name: "desk.rules",
    description: "The rules of the desk in the order they run, those switched off included.",
    access: "read",
    input: z.object({}),
    output: z.array(Rule),
  },
  (_input, { rules }) => rules.list({ orderBy: { position: "asc", id: "asc" } }),
);
