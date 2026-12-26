import { table } from "@stackforge/sdk";

import { Ticket } from "../../domain/entities/ticket.entity.ts";

export const tickets = table("tickets", {
  description: "Every ticket, those solved, merged or reported as spam included.",
  row: Ticket,
  unique: [["number"]],
  indexes: [["state", "replyDue"], ["assigneeId", "state"], ["inboxId", "state"], ["customerId"]],
  people: { assigneeId: "mention" },
  search: { subject: 5 },
});
