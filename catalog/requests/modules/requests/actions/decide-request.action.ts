import { action, domainError, z } from "@stackforge/sdk";

import { Request } from "../domain/entities/request.entity.ts";
import { runKey } from "../services/desk.service.ts";
import { approval } from "../workflows/approval.workflow.ts";

/** Not a tool of assistants: a person decides, on a page. */
export const decideRequest = action(
  {
    name: "requests.decide",
    description:
      "Approve or decline a request that waits for the person. A comment goes with it: why it is declined, on what condition it is approved. An answer cannot be taken back.",
    access: "write",
    interfaces: ["web"],
    input: z.object({
      id: z.string(),
      approved: z.boolean(),
      comment: z.string().trim().max(1000).default(""),
    }),
    output: z.object({ id: z.string(), status: z.string() }),
  },
  async ({ id, approved, comment }, { approvals, clock, desk, person, workflows }) => {
    const row = await desk.readable(id);
    const lane = Request.turn(row, person.id);
    if (lane?.kind !== "approval")
      throw domainError("CONFLICT", "This request no longer waits for you.");
    if (!approved && comment === "")
      throw domainError("INVALID_INPUT", "Say why you decline: the reason stays on the request.");
    await approvals.answer(
      { run: `${approval.name}/${runKey(row)}`, step: `approve ${lane.id}` },
      { approved, ...(comment === "" ? {} : { comment }) },
    );
    const at = clock.now().toISOString();
    const next = await desk.record(id, lane.id, {
      by: person.id,
      ok: approved,
      at,
      note: comment || null,
    });
    // One no ends it: those asked at the same time have nothing left to answer.
    if (!approved) await workflows.cancel(approval, { key: runKey(row) });
    return { id, status: next.status };
  },
);
