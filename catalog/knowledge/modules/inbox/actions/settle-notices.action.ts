import { action, z } from "@stackforge/sdk";

export const settleNotices = action(
  {
    name: "inbox.done",
    description:
      "Say that lines of the person's Inbox are dealt with; `on` false puts them back. A page to read, to check or to approve leaves by itself once that is done.",
    access: "read",
    input: z.object({
      notices: z.array(z.string()).min(1).max(200),
      on: z.boolean().default(true),
    }),
  },
  async ({ notices: ids, on }, { notices, clock }) => {
    const named = await notices.list({ where: { id: { in: ids } }, limit: ids.length });
    const threads = named.flatMap((n) => (n.commentId === null ? [] : [n.commentId]));
    await notices.updateMany({
      // A line stands for everything said in its thread.
      where: { OR: [{ id: { in: ids } }, { commentId: { in: threads } }] },
      set: { doneAt: on ? clock.now() : null },
    });
  },
);
