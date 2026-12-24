import { action, z } from "@stackforge/sdk";

import { Notification, type NotificationRow } from "../domain/entities/notification.entity.ts";

export const markRead = action(
  {
    name: "inbox.markRead",
    description:
      "Mark inbox lines as read (ids), or all of them (all: true); unread: true marks them unread again.",
    access: "read",
    input: z
      .object({
        ids: z.array(z.string()).max(500).default([]),
        all: z.boolean().default(false),
        unread: z.boolean().default(false),
      })
      .refine((i) => i.all || i.ids.length > 0, { message: "Give ids, or all: true." }),
    output: z.object({ changed: z.int() }),
  },
  async ({ ids, all, unread }, { notifications, person, clock }) => {
    const picked = { personId: person.id, ...(all ? { archivedAt: null } : { id: { in: ids } }) };
    let changed = 0;
    for await (const n of notifications.each({ where: picked }) as AsyncIterable<NotificationRow>) {
      const next = unread ? Notification.unread(n) : Notification.read(n, clock.now());
      if (next.readAt?.getTime() !== n.readAt?.getTime()) {
        await notifications.update(next);
        changed += 1;
      }
    }
    return { changed };
  },
);
