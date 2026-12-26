import { query, z } from "@stackforge/sdk";

import type { DirectoryApi, PersonRow } from "../../directory/index.ts";
import { Leave, type LeaveRow } from "../domain/entities/leave.entity.ts";
import type { RulesRow } from "../domain/entities/rules.entity.ts";
import type { Left } from "../services/ledger.service.ts";

export const toDecide = query(
  {
    name: "timeoff.toDecide",
    description:
      "The requests that wait for the person who asks: those of their direct reports, or for HR those that nobody else decides.",
    access: "read",
    input: z.object({}),
    output: z.array(
      Leave.pick({
        id: true,
        personId: true,
        kind: true,
        from: true,
        to: true,
        half: true,
        days: true,
        note: true,
      }).extend({ name: z.string(), left: z.number().nullable() }),
    ),
  },
  async (_input, { leaves, ledger, modules, person }) => {
    const rules: RulesRow = await ledger.rules();
    const waiting: LeaveRow[] = await leaves.list({
      where: { state: "waiting" },
      orderBy: { from: "asc" },
      limit: 1000,
    });
    if (waiting.length === 0) return [];
    const everyone = await (modules.directory as DirectoryApi).all();
    const people = new Map(everyone.map((p) => [p.id, p]));
    const mine = (who: PersonRow) => {
      const nobody = rules.decide === "hr" || who.above.length === 0;
      return nobody
        ? person.has("hr") && (who.memberId !== person.id || who.above.length === 0)
        : who.above[0] === person.id;
    };
    const balances: Map<string, Left> = rules.counting ? await ledger.balances() : new Map();
    return waiting
      .filter((leave) => mine(people.get(leave.personId)!))
      .map((leave) => ({
        ...leave,
        name: people.get(leave.personId)!.name,
        left:
          rules.counting && (leave.kind === "paid" || leave.kind === "rtt")
            ? (balances.get(leave.personId)?.[leave.kind] ?? 0)
            : null,
      }));
  },
);
