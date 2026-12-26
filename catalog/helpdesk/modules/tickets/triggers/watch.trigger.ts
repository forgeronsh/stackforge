import { on, trigger } from "@stackforge/sdk";

import type { RuleRow } from "../../desk/index.ts";
import { Ticket, type TicketRow } from "../domain/entities/ticket.entity.ts";

/** Time passes for the tickets: the snoozed ones come back, the rules about time run. */
export const watch = trigger(
  {
    name: "watch",
    description: "Bring back the tickets whose snooze ends, and run the rules about time.",
    on: on.cron("*/5 * * * *"),
  },
  async ({ step, scheduledAt }, { tickets, keeper, rulebook, modules, post }) => {
    const back: string[] = await step("back", async () =>
      (await tickets.list({ where: { state: "snoozed", snoozedUntil: { lte: scheduledAt } } })).map(
        (t: TicketRow) => t.id,
      ),
    );
    for (const id of back) {
      await step(`wake-${id}`, async () => {
        const ticket: TicketRow = await tickets.get(id);
        if (ticket.state !== "snoozed" || ticket.snoozedUntil === null) return;
        const work = keeper.begin([ticket]);
        work.set(Ticket.reopen(ticket));
        work.event(id, "Back from its snooze");
        await post.tell(
          [ticket.assigneeId],
          ticket,
          `#${ticket.number} is back from its snooze`,
          ticket.subject,
        );
        await work.save();
      });
    }
    const waits: string[] = await step("waits", async () => {
      const rules: RuleRow[] = await modules.desk.rules();
      const on = new Set(rules.map((r) => r.when.on));
      const states = [...(on.has("silent") ? ["waiting"] : []), ...(on.has("due") ? ["open"] : [])];
      if (states.length === 0) return [];
      const rows: TicketRow[] = await tickets.list({ where: { state: { in: states } } });
      return rows.filter((t) => t.state === "waiting" || t.replyDue !== null).map((t) => t.id);
    });
    if (waits.length === 0) return;
    await step("rules", async () => {
      const work = keeper.begin(await keeper.all(waits));
      for (const id of waits) await rulebook.due(work, id, scheduledAt);
      await work.save();
    });
  },
);
