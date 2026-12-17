import { table } from "@stackforge/sdk";

import { Status } from "../../domain/entities/status.entity.ts";

export const statuses = table("statuses", {
  description: "The workflow statuses of every team.",
  row: Status,
  indexes: [["teamId"]],
});
