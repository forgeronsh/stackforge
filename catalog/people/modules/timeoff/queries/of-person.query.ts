import { query, z } from "@stackforge/sdk";

import type { DirectoryApi } from "../../directory/index.ts";
import { Leave, type LeaveRow } from "../domain/entities/leave.entity.ts";
import { Rules } from "../domain/entities/rules.entity.ts";

export const ofPerson = query(
  {
    name: "timeoff.of",
    description:
      "The time off of one person (oneself by default) with their counters, for them, the managers above and HR. Nothing for the others.",
    access: "read",
    interfaces: ["web", "api"],
    input: z.object({ personId: z.string().optional() }),
    output: z.object({
      rules: Rules,
      left: z.object({ paid: z.number(), rtt: z.number() }).nullable(),
      leaves: z.array(
        Leave.omit({ certificateKey: true, before: true, cancelledAt: true }).extend({
          certificate: z.boolean(),
        }),
      ),
    }),
  },
  async ({ personId }, { leaves, ledger, modules, person }) => {
    const directory = modules.directory as DirectoryApi;
    const rules = await ledger.rules();
    const who = personId === undefined ? await directory.me() : await directory.person(personId);
    const close =
      who !== null &&
      (person.has("hr") || who.memberId === person.id || who.above.includes(person.id));
    if (!close) return { rules, left: null, leaves: [] };
    const rows: LeaveRow[] = await leaves.list({
      where: { personId: who.id, state: { ne: "cancelled" } },
      orderBy: { from: "desc" },
      limit: 200,
    });
    return {
      rules,
      left: await ledger.left(who.id),
      leaves: rows.map((row) => ({ ...row, certificate: row.certificateKey !== null })),
    };
  },
);
