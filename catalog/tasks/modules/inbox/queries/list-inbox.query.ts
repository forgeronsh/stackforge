import { query, z } from "@stackforge/sdk";

import { Notification } from "../domain/entities/notification.entity.ts";

export const listInbox = query(
  {
    name: "inbox.list",
    description:
      "The person's inbox, newest first: assignments, mentions, comments and changes on the issues they follow. unread: true keeps the unread ones; archived: true lists the cleared ones.",
    access: "read",
    input: z.object({
      unread: z.boolean().default(false),
      archived: z.boolean().default(false),
      limit: z.int().min(1).max(200).default(50),
    }),
    output: z.object({ items: z.array(Notification), unread: z.int() }),
  },
  async ({ unread, archived, limit }, { db, person, clock }) => {
    const now = clock.now().toISOString();
    const visible = (q: any) =>
      q
        .where("personId", "=", person.id)
        .where("archivedAt", archived ? "is not" : "is", null)
        .where((eb: any) => eb.or([eb("snoozedUntil", "is", null), eb("snoozedUntil", "<=", now)]));
    const items = await visible(db.selectFrom("notifications").selectAll())
      .$if(unread, (q: any) => q.where("readAt", "is", null))
      .orderBy("at", "desc")
      .orderBy("id", "desc")
      .limit(limit)
      .execute();
    const count = (await visible(
      db.selectFrom("notifications").select((eb: any) => eb.fn.countAll().as("n")),
    )
      .where("readAt", "is", null)
      .executeTakeFirst()) as { n: number } | undefined;
    return { items, unread: archived ? 0 : Number(count?.n ?? 0) };
  },
);
