import { table } from "@stackforge/sdk";

import { Request } from "../../domain/entities/request.entity.ts";

export const requests = table("requests", {
  description: "Every request, drafts included, with its answers and its steps.",
  row: Request,
  // The request stays when someone is erased: the company keeps what was bought and approved.
  people: {
    byId: "mention",
    ownerId: "mention",
    backById: "mention",
    waitingIds: "mention",
    askedIds: "mention",
    steps: "mention",
    values: "mention",
  },
  indexes: [["byId"], ["status"], ["typeId", "status"]],
});
