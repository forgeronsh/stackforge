import { table } from "@stackforge/sdk";

import { Notification } from "../../domain/entities/notification.entity.ts";

export const notifications = table("notifications", {
  description: "The inbox of every person: one line per thing they should know.",
  row: Notification,
  people: { personId: "about", actorId: "mention" },
  indexes: [["personId", "at"]],
});
