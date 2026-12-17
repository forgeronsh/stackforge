import { query, z } from "@stackforge/sdk";

const Counts = z.object({ total: z.int(), started: z.int(), completed: z.int(), percent: z.int() });

export const projectProgress = query(
  {
    name: "issues.projectProgress",
    description:
      "How far a project is: its issues in total, started and done (canceled ones left out), overall and per milestone.",
    access: "read",
    input: z.object({ projectId: z.string() }),
    output: Counts.extend({ milestones: z.record(z.string(), Counts) }),
  },
  async ({ projectId }, { db, tracker }) => {
    await tracker.planning().project(projectId);
    const readable = (await tracker.readableTeamIds()) as string[];
    const rows = (await db
      .selectFrom("issues")
      .select(["family", "milestoneId"])
      .where("projectId", "=", projectId)
      .where("teamId", "in", readable.length ? readable : [""])
      .where("trashedAt", "is", null)
      .where("family", "not in", ["canceled", "duplicate"])
      .execute()) as { family: string; milestoneId: string | null }[];
    const count = (list: typeof rows) => {
      const total = list.length;
      const completed = list.filter((r) => r.family === "completed").length;
      const started = list.filter((r) => r.family === "started").length;
      return {
        total,
        started,
        completed,
        percent: total === 0 ? 0 : Math.round((completed / total) * 100),
      };
    };
    const milestones: Record<string, z.output<typeof Counts>> = {};
    for (const id of new Set(
      rows.map((r) => r.milestoneId).filter((m): m is string => m !== null),
    )) {
      milestones[id] = count(rows.filter((r) => r.milestoneId === id));
    }
    return { ...count(rows), milestones };
  },
);
