import { table } from "@stackforge/sdk";

import { Task } from "../../domain/entities/task.entity.ts";

export const tasks = table("tasks", { description: "One row per task", row: Task });
