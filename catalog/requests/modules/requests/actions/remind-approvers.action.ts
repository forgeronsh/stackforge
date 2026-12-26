import { action, domainError, z } from "@stackforge/sdk";

/** One reminder in this time: people are asked, not pressed. */
const PAUSE = 4 * 3_600_000;

export const remindApprovers = action(
  {
    name: "requests.remind",
    description:
      "Remind the people a request waits for, by mail and in their notifications. Once every 4 hours at most.",
    access: "write",
    input: z.object({ id: z.string() }),
    output: z.object({ reminded: z.int() }),
  },
  async ({ id }, { clock, desk, requests }) => {
    const row = await desk.owned(id);
    if (row.waitingIds.length === 0)
      throw domainError("CONFLICT", "This request waits for nobody now.");
    const now = clock.now();
    if (row.remindedAt && now.getTime() - row.remindedAt.getTime() < PAUSE)
      throw domainError("CONFLICT", "They were reminded less than 4 hours ago.");
    await desk.tell(row.waitingIds, row, `Still waiting for you: ${row.title}`);
    await requests.save({ ...row, remindedAt: now });
    return { reminded: row.waitingIds.length };
  },
);
