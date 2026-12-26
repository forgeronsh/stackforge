// Files an issue: the steps issues.create, templates and recurring issues share.
import { service, type Context } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { Issue, type IssueChanges, type IssueRow } from "../domain/entities/issue.entity.ts";

export interface Opening extends IssueChanges {
  title: string;
  statusId?: string;
  triage?: boolean;
  source?: IssueRow["source"];
}

export const opener = service("opener", (ctx: Context) => {
  const { issues, ids, caller, clock, events } = ctx;
  const tracker = ctx.tracker as any;
  return {
    /** Files the issue in the team, as `creatorId` (whoever asks by default). */
    async open(team: TeamRow, opening: Opening, creatorId: string = caller.id): Promise<IssueRow> {
      const { statusId, triage = false, source, ...fields } = opening;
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
        teamId: team.id,
        number,
        key,
        // Set by setStatus below, with the timestamps of its family.
        statusId: "",
        family: "backlog",
        creatorId,
        // A program has no inbox: it follows nothing.
        subscriberIds: [
          ...new Set([
            ...(caller.kind === "machine" ? [] : [creatorId]),
            ...(assigneeId ? [assigneeId] : []),
          ]),
        ],
        sortOrder: await tracker.lastSortOrder(team.id),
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
      const issue: IssueRow = await issues.insert(await tracker.serviceLevel(team, null, placed));
      await tracker.record(issue.id, "created");
      events.emit("issue.created", {
        issueId: issue.id,
        key: issue.key,
        title: issue.title,
        teamId: team.id,
        actorId: creatorId,
        assigneeId,
        triage: issue.family === "triage",
        subscriberIds: issue.subscriberIds,
      });
      return issue;
    },
  };
});
