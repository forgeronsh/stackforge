// The rules, and what is left on the counters.
import { service, type Context } from "@stackforge/sdk";

import type { EntryRow } from "../domain/entities/entry.entity.ts";
import type { CounterValue, LeaveRow } from "../domain/entities/leave.entity.ts";
import { DEFAULT_RULES, type RulesRow } from "../domain/entities/rules.entity.ts";

export type Left = Record<CounterValue, number>;

const round = (n: number) => Math.round(n * 100) / 100;

export const ledger = service("ledger", ({ rules, entries, leaves }: Context) => {
  const current = async (): Promise<RulesRow> => (await rules.find("org")) ?? DEFAULT_RULES;

  /** Days left by person: what the counters gained, less what is booked or asked. */
  const balances = async (personId?: string): Promise<Map<string, Left>> => {
    const left = new Map<string, Left>();
    const add = (id: string, kind: CounterValue, days: number) => {
      const row = left.get(id) ?? { paid: 0, rtt: 0 };
      row[kind] = round(row[kind] + days);
      left.set(id, row);
    };
    const whose = personId === undefined ? {} : { personId };
    for await (const entry of entries.each({ where: whose }) as AsyncIterable<EntryRow>)
      add(entry.personId, entry.kind, entry.days);
    const held = {
      ...whose,
      state: { in: ["waiting", "approved"] },
      kind: { in: ["paid", "rtt"] },
    };
    for await (const leave of leaves.each({ where: held }) as AsyncIterable<LeaveRow>)
      add(leave.personId, leave.kind as CounterValue, -leave.days);
    return left;
  };

  return {
    rules: current,
    balances,
    /** What is left to someone; null while days are not counted. */
    left: async (personId: string): Promise<Left | null> =>
      (await current()).counting
        ? ((await balances(personId)).get(personId) ?? { paid: 0, rtt: 0 })
        : null,
  };
});
