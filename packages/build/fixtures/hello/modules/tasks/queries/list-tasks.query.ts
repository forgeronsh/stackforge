import { query, z } from "@stackforge/sdk";

import { Task } from "../domain/entities/task.entity.ts";

console.log("printed while loading");

export const listTasks = query(
  {
    name: "tasks.list",
    description: "List the tasks.",
    access: "read",
    input: z.object({ done: z.boolean().optional() }),
    output: z.array(Task.schema),
  },
  async () => [],
);
