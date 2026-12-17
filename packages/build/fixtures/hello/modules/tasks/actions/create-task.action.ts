import { action, z } from "@stackforge/sdk";

import { Task } from "../domain/entities/task.entity.ts";

export const createTask = action(
  {
    name: "tasks.create",
    description: "Create a task.",
    access: "write",
    input: z.object({ title: z.string().min(1).max(200) }),
    output: Task,
    cliArgs: ["title"],
    emits: ["task.created"],
  },
  async (input: { title: string }) => ({ id: "t1", title: input.title, done: false }),
);
