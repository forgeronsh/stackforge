import { action, z } from "@stackforge/sdk";

import { Notification, type NotificationRow } from "../domain/entities/notification.entity.ts";

export const archiveNotifications = action(
  {
    name: "inbox.archive",
    description: "Clear inbox lines (ids), or every line already read (read: true).",
    access: "read",
    input: z
      .object({ ids: z.array(z.string()).max(500).default([]), read: z.boolean().default(false) })
      .refine((i) => i.read || i.ids.length > 0, { message: "Give ids, or read: true." }),
    output: z.object({ archived: z.int() }),
  },
  async ({ ids, read }, { notifications, person, clock }) => {
    const picked = {
      personId: person.id,
      archivedAt: null,
      ...(read ? { readAt: { ne: null } } : { id: { in: ids } }),
    };
    let archived = 0;
    for await (const n of notifications.each({ where: picked }) as AsyncIterable<NotificationRow>) {
      await notifications.update(Notification.archive(n, clock.now()));
      archived += 1;
    }
    return { archived };
  },
);
