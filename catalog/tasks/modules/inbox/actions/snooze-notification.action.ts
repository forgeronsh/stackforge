import { action, domainError, z } from "@stackforge/sdk";

import { Notification } from "../domain/entities/notification.entity.ts";

export const snoozeNotification = action(
  {
    name: "inbox.snooze",
    description:
      "Hide an inbox line until a moment (ISO date and time); it comes back unread. until: null brings it back now.",
    access: "read",
    input: z.object({ id: z.string(), until: z.coerce.date().nullable() }),
    output: Notification,
  },
  async ({ id, until }, { notifications, person, clock }) => {
    const n = await notifications.get(id);
    if (n.personId !== person.id) throw domainError("NOT_FOUND", `No inbox line ${id}.`);
    if (until === null) return notifications.update(Notification.wake(n));
    if (until <= clock.now()) throw domainError("INVALID_INPUT", "Snooze until a moment to come.");
    return notifications.update(Notification.snooze(n, until));
  },
);
