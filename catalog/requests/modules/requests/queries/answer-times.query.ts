import { query, z } from "@stackforge/sdk";

import type { RequestRow } from "../domain/entities/request.entity.ts";

/** Below this many answers, a usual time says nothing. */
const ENOUGH = 3;

export const answerTimes = query(
  {
    name: "requests.answerTimes",
    description:
      "How long each type of request usually waits for its answer (the median, in milliseconds), from the last 500 that were closed.",
    access: "read",
    input: z.object({}),
    output: z.record(z.string(), z.number()),
  },
  async (_, { requests }) => {
    const rows: RequestRow[] = await requests.list({
      where: { status: { in: ["approved", "declined"] } },
      orderBy: { closedAt: "desc" },
      limit: 500,
    });
    const times = new Map<string, number[]>();
    for (const row of rows) {
      const last = row.steps
        .flatMap((s) => s.lanes)
        .filter((l) => l.kind === "approval")
        .flatMap((l) => l.answers.map((a) => Date.parse(a.at)));
      if (last.length === 0 || row.sentAt === null) continue;
      const time = Math.max(...last) - row.sentAt.getTime();
      times.set(row.typeId, [...(times.get(row.typeId) ?? []), time]);
    }
    return Object.fromEntries(
      [...times]
        .filter(([, all]) => all.length >= ENOUGH)
        .map(([type, all]) => [type, all.sort((a, b) => a - b)[Math.floor(all.length / 2)]!]),
    );
  },
);
