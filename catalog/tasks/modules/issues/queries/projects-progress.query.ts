import { query, z } from "@stackforge/sdk";

export const projectsProgress = query(
  {
    name: "issues.projectsProgress",
    description:
      "How far every project is, by project id: its issues in total and done (canceled ones left out). A project without issues is absent.",
    access: "read",
    input: z.object({}),
    output: z.record(z.string(), z.object({ total: z.int(), completed: z.int() })),
  },
  async (_input, { db, tracker }) => {
    const readable = (await tracker.readableTeamIds()) as string[];
    const rows = (await db
      .selectFrom("issues")
      .select((eb: any) => ["projectId", "family", eb.fn.countAll().as("n")])
      .where("projectId", "is not", null)
      .where("teamId", "in", readable.length ? readable : [""])
      .where("trashedAt", "is", null)
      .where("family", "not in", ["canceled", "duplicate"])
      .groupBy(["projectId", "family"])
      .execute()) as { projectId: string; family: string; n: number }[];
    const counts: Record<string, { total: number; completed: number }> = {};
    for (const { projectId, family, n } of rows) {
      const count = (counts[projectId] ??= { total: 0, completed: 0 });
      count.total += Number(n);
      if (family === "completed") count.completed += Number(n);
    }
    return counts;
  },
);
