import { table } from "@stackforge/sdk";

import { Inbox } from "../../domain/entities/inbox.entity.ts";

export const inboxes = table("inboxes", {
  description: "The inboxes of the desk: Support, Billing.",
  row: Inbox,
});
