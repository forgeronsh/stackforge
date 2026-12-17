import { query, z } from "@stackforge/sdk";

import { Greeting } from "../domain/entities/greeting.entity.ts";

export const listGreetings = query(
  {
    name: "greetings.list",
    description: "List the greetings said, newest first.",
    access: "read",
    input: z.object({ limit: z.int().min(1).max(100).default(20) }),
    output: z.array(Greeting),
  },
  ({ limit }, { db }) =>
    db.selectFrom("greetings").selectAll().orderBy("saidAt", "desc").limit(limit).execute(),
);
