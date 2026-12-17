import { event, z } from "@stackforge/sdk";

export const taskCreated = event({ name: "task.created", payload: z.object({ id: z.string() }) });
