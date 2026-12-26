import { action, z } from "@stackforge/sdk";

import { Request } from "../domain/entities/request.entity.ts";
import { runKey } from "../services/desk.service.ts";
import { approval } from "../workflows/approval.workflow.ts";

export const withdrawRequest = action(
  {
    name: "requests.withdraw",
    description:
      "Withdraw a request the person sent, while nobody finished answering it. It is over: to ask again, they send a new one.",
    access: "write",
    confirm: true,
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string() }),
  },
  async ({ id }, { clock, desk, workflows }) => {
    const row = await desk.owned(id);
    const next = Request.withdraw(row, clock.now());
    await workflows.cancel(approval, { key: runKey(row) });
    await desk.move(row, next);
    return { id };
  },
);
