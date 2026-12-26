import { table } from "@stackforge/sdk";

import { Request } from "../../domain/entities/request.entity.ts";

export const requests = table("requests", {
  description: "Every request, drafts included, with its answers and its steps.",
  row: Request,
  indexes: [["byId"], ["status"], ["typeId", "status"]],
});
