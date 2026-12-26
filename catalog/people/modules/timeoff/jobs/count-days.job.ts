import { job } from "@stackforge/sdk";

import { addMonths, dayOf } from "../../../shared/days.ts";
import { Person, type DirectoryApi } from "../../directory/index.ts";
import { earnedIn, rttFor, type EntryRow } from "../domain/entities/entry.entity.ts";
import type { LeaveRow } from "../domain/entities/leave.entity.ts";
import type { RulesRow } from "../domain/entities/rules.entity.ts";

/** On the first of each month: the paid leave of the month before, and in January the RTT. */
export const countDays = job(
  {
    name: "count-days",
    cron: "20 0 1 * *",
    timezone: "Europe/Paris",
    description: "Add the days of leave earned, and take off the RTT lost at the end of the year.",
  },
  async ({ step, scheduledAt }, { entries, leaves, ledger, modules }) => {
    const rules: RulesRow = await ledger.rules();
    if (!rules.counting) return;
    const today = dayOf(scheduledAt);
    const year = Number(today.slice(0, 4));
    // A run that comes late counts as the first of its month.
    const first = `${today.slice(0, 7)}-01`;
    const month = addMonths(first.slice(0, 7), -1);
    const everyone = await (modules.directory as DirectoryApi).all();

    // The id says what the line is for: running twice adds nothing.
    const write = async (id: string, line: Omit<EntryRow, "id" | "on">) => {
      if (line.days !== 0 && (await entries.find(id)) === null)
        await entries.insert({ id, on: today, ...line });
    };

    for (const person of everyone) {
      if (!Person.isHere(person, today) || !Person.earns(person)) continue;
      const { id: personId, startOn } = person;
      await step(`count-${personId}`, async () => {
        if (rules.rttLost && first.endsWith("-01-01")) {
          const before = { personId, kind: "rtt" };
          const gained: EntryRow[] = await entries.list({
            where: { ...before, on: { lt: first } },
          });
          const taken: LeaveRow[] = await leaves.list({
            where: { ...before, state: { in: ["waiting", "approved"] }, from: { lt: first } },
          });
          const rest = [...gained.map((e) => e.days), ...taken.map((l) => -l.days)];
          const lost = Math.max(0, Math.round(rest.reduce((a, b) => a + b, 0) * 100) / 100);
          await write(`${personId}:rtt-lost:${year - 1}`, {
            personId,
            kind: "rtt",
            days: -lost,
            reason: `Not taken in ${year - 1}`,
          });
        }
        await write(`${personId}:paid:${month}`, {
          personId,
          kind: "paid",
          days: earnedIn(month, startOn, rules.paidPerMonth),
          reason: `Earned in ${month}`,
        });
        await write(`${personId}:rtt:${year}`, {
          personId,
          kind: "rtt",
          days: rttFor(year, startOn, rules.rttPerYear),
          reason: `For ${year}`,
        });
      });
    }
  },
);
