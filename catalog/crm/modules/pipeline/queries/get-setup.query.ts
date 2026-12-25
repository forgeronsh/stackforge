import { query, z } from "@stackforge/sdk";

import { dayIn, nextQuarter, quarterOf } from "../../../shared/domain/day.ts";
import { CrmSettings } from "../domain/entities/crm-settings.entity.ts";
import { Stage } from "../domain/entities/stage.entity.ts";
import { targetOf, type TargetRow } from "../domain/entities/target.entity.ts";
import type { Board } from "../services/board.service.ts";

const Quarter = z.object({ id: z.string(), amount: z.number().nullable() });

export const getSetup = query(
  {
    name: "pipeline.setup",
    description:
      "How the CRM is set: the stages in order (odds in percent, days before a deal is not moving), the reasons of loss, the currency, who may do what, the target of this quarter and of the next one, whether answers to emails can come back in the CRM, today's date and who asks.",
    access: "read",
    input: z.object({}),
    output: z.object({
      today: z.string(),
      me: z.object({ id: z.string(), writes: z.boolean(), manager: z.boolean() }),
      stages: z.array(Stage),
      settings: CrmSettings,
      targets: z.array(Quarter),
      receives: z.boolean(),
    }),
  },
  async (_input, ctx) => {
    const { clock, person, targets } = ctx;
    const board = ctx.board as Board;
    const today = dayIn(clock.now(), person.timeZone);
    const set = (await targets.list()) as TargetRow[];
    const now = quarterOf(today);
    return {
      today,
      me: { id: person.id, writes: person.has("write"), manager: person.has("manage") },
      stages: await board.stages(),
      settings: await board.settings(),
      receives: await board.receives(),
      targets: [now, nextQuarter(now)].map((id) => ({ id, amount: targetOf(set, id) })),
    };
  },
);
