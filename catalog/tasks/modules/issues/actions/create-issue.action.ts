import { action, z } from "@stackforge/sdk";

import { Issue, IssueFields, IssueSource } from "../domain/entities/issue.entity.ts";

export const createIssue = action(
  {
    name: "issues.create",
    description:
      "File an issue in a team. It takes the next key of the team (OPS-143) and the team's default status, or Triage when triage: true (requests from outside the team). Give a statusId, assignee, priority (1 urgent to 4 low), labels, estimate, due date, project, milestone, cycle, or a parent to make it a sub-issue.",
    access: "write",
    input: IssueFields.partial()
      .required({ title: true })
      .extend({
        teamId: z.string(),
        statusId: z.string().optional(),
        triage: z.boolean().default(false),
        source: IssueSource.optional(),
      }),
    output: Issue,
    emits: ["issue.created"],
    cliArgs: ["teamId", "title"],
  },
  async (input, { issues, tracker, ids, person, clock, authorize, events }) => {
    const { teamId, statusId, triage, source, ...fields } = input;
    const team = await tracker.teams().team(teamId);
    authorize("team.file", team);
    const status =
      statusId !== undefined
        ? await tracker.statusOf(team, statusId)
        : triage && team.settings.triage.enabled
          ? await tracker.firstOf(team, "triage")
          : await tracker.teams().status(team.defaultStatusId);
    await tracker.checkLabels(team, fields.labelIds ?? []);
    tracker.checkEstimate(team, fields.estimate ?? null);
    await tracker.checkPlan(team, fields, { projectId: null });
    const id = ids.next("is");
    const parentId = await tracker.checkParent(id, fields.parentId ?? null);
    const { number, key } = await tracker.takeKey(team, id);
    const assigneeId = fields.assigneeId ?? null;
    const draft = Issue.create({
      title: fields.title,
      description: fields.description ?? "",
      priority: fields.priority ?? 0,
      estimate: fields.estimate ?? null,
      assigneeId,
      labelIds: [...new Set(fields.labelIds ?? [])],
      dueDate: fields.dueDate ?? null,
      parentId,
      projectId: fields.projectId ?? null,
      milestoneId: fields.milestoneId ?? null,
      cycleId: fields.cycleId ?? null,
      links: fields.links ?? [],
      id,
      teamId,
      number,
      key,
      // Set by setStatus below, with the timestamps of its family.
      statusId: "",
      family: "backlog",
      creatorId: person.id,
      subscriberIds: [...new Set([person.id, ...(assigneeId ? [assigneeId] : [])])],
      sortOrder: await tracker.lastSortOrder(teamId),
      source: source ?? null,
      sla: null,
      duplicateOfId: null,
      snoozedUntil: null,
      startedAt: null,
      completedAt: null,
      canceledAt: null,
      archivedAt: null,
      trashedAt: null,
    });
    const placed = await tracker.autoCycle(team, Issue.setStatus(draft, status, clock.now()));
    const issue = await issues.insert(await tracker.serviceLevel(team, null, placed));
    await tracker.record(issue.id, "created");
    events.emit("issue.created", {
      issueId: issue.id,
      key: issue.key,
      title: issue.title,
      teamId,
      actorId: person.id,
      assigneeId,
      triage: issue.family === "triage",
      subscriberIds: issue.subscriberIds,
    });
    return issue;
  },
);
