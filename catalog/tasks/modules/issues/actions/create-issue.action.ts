import { action, domainError, z } from "@stackforge/sdk";

import { Issue, IssueFields, IssueSource } from "../domain/entities/issue.entity.ts";
import { Template, type TemplateRow } from "../domain/entities/template.entity.ts";

export const createIssue = action(
  {
    name: "issues.create",
    description:
      "File an issue in a team. It takes the next key of the team (OPS-143) and the team's default status, or Triage when triage: true (requests from outside the team). Give a statusId, assignee, priority (1 urgent to 4 low), labels, estimate, due date, project, milestone, cycle, or a parent to make it a sub-issue. templateId fills in what is not given from a template, and files its sub-issues.",
    access: "write",
    input: IssueFields.partial().extend({
      teamId: z.string(),
      title: IssueFields.shape.title.optional(),
      statusId: z.string().optional(),
      triage: z.boolean().default(false),
      source: IssueSource.optional(),
      templateId: z.string().optional(),
    }),
    output: Issue,
    emits: ["issue.created"],
    cliArgs: ["teamId", "title"],
  },
  async (input, { tracker, opener, templates, clock, authorize }) => {
    const { teamId, templateId, ...typed } = input;
    const team = await tracker.teams().team(teamId);
    authorize("team.file", team);
    if (!templateId) return opener.open(team, { ...typed, title: typed.title ?? "Untitled issue" });
    const template: TemplateRow = await templates.get(templateId);
    if (template.archivedAt || (template.teamId !== null && template.teamId !== teamId))
      throw domainError(
        "INVALID_INPUT",
        `The template ${template.name} is not offered to ${team.key}.`,
      );
    const filled = Template.fill(template, typed);
    const due = template.fields.dueInDays;
    if (typed.dueDate === undefined && due !== null)
      filled.dueDate = new Date(clock.now().getTime() + due * 86_400_000)
        .toISOString()
        .slice(0, 10);
    const parent = await opener.open(team, filled as never);
    for (const sub of template.fields.subIssues)
      await opener.open(team, { ...sub, parentId: parent.id, projectId: parent.projectId });
    return parent;
  },
);
