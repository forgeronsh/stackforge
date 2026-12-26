import { action, domainError, z } from "@stackforge/sdk";

import { Request } from "../domain/entities/request.entity.ts";

export const finishTask = action(
  {
    name: "requests.finish",
    description:
      "Say that what the person had to do for an approved request is done: the order is placed, the days are booked.",
    access: "write",
    input: z.object({ id: z.string(), comment: z.string().trim().max(1000).default("") }),
    output: z.object({ id: z.string(), status: z.string() }),
  },
  async ({ id, comment }, { clock, desk, person }) => {
    const row = await desk.readable(id);
    const lane = Request.turn(row, person.id);
    if (lane?.kind !== "task") throw domainError("CONFLICT", "Nothing waits for you here.");
    const at = clock.now().toISOString();
    const next = await desk.record(id, lane.id, {
      by: person.id,
      ok: true,
      at,
      note: comment || null,
    });
    return { id, status: next.status };
  },
);
