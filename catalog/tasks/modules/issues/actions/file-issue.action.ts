import { action, domainError, z } from "@stackforge/sdk";

/**
 * The small, stable door other apps use to file an issue (published in bridges/ as
 * `file-issue`): a team by its key, a title, a description and where the request comes from.
 * It goes to the team's Triage while the team has it on, like any request from outside.
 */
export const fileIssue = action(
  {
    name: "issues.file",
    description:
      "File a request as an issue in a team given by its key (OPS): it lands in the team's Triage while the team has it on. from names where it comes from (Notes, and a link back). Other apps call it through the bridge file-issue.",
    access: "write",
    input: z.object({
      team: z.string().min(1).max(10),
      title: z.string().min(1).max(500),
      description: z.string().max(100_000).optional(),
      from: z
        .object({ label: z.string().min(1).max(200), ref: z.string().max(200).optional() })
        .optional(),
    }),
    output: z.object({ id: z.string(), key: z.string(), title: z.string() }),
    emits: ["issue.created"],
    cliArgs: ["team", "title"],
  },
  async (input, { tracker, opener, authorize }) => {
    const key = input.team.toUpperCase();
    const teams = await tracker.teams().all();
    const team = teams.find((t: { key: string; archivedAt: Date | null }) => t.key === key);
    if (!team || team.archivedAt) throw domainError("NOT_FOUND", `No team ${key}.`);
    authorize("team.file", team);
    const issue = await opener.open(team, {
      title: input.title,
      description: input.description ?? "",
      triage: true,
      ...(input.from
        ? { source: { kind: "app" as const, label: input.from.label, ref: input.from.ref ?? null } }
        : {}),
    });
    return { id: issue.id, key: issue.key, title: issue.title };
  },
);
