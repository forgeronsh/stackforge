// The steps every issue action shares: find an issue by id or key, check what the team
// allows (labels, estimates, parent), take the next key, keep the history, tell the others.
import { domainError, service, type Context } from "@stackforge/sdk";

import type { CycleRow, MilestoneRow, ProjectRow } from "../../planning/index.ts";
import type { LabelRow, StatusRow, TeamRow } from "../../teams/index.ts";
import { HistoryEntry, type HistoryEntryRow } from "../domain/entities/history-entry.entity.ts";
import { Issue, type Change, type IssueRow } from "../domain/entities/issue.entity.ts";
import { Estimate } from "../domain/value-objects/estimate.vo.ts";
import { ServiceLevel } from "../domain/value-objects/service-level.vo.ts";
import { IssueKey } from "../domain/value-objects/issue-key.vo.ts";

/** Gap left between two issues placed one after the other. */
const SPACING = 1024;
/** How deep sub-issues go. */
const MAX_DEPTH = 8;

interface Teams {
  team(teamId: string): Promise<TeamRow>;
  all(): Promise<TeamRow[]>;
  status(statusId: string): Promise<StatusRow>;
  statuses(teamId: string): Promise<StatusRow[]>;
  labels(ids: readonly string[]): Promise<LabelRow[]>;
}

interface Planning {
  cycle(cycleId: string): Promise<CycleRow>;
  project(projectId: string): Promise<ProjectRow>;
  milestone(milestoneId: string): Promise<MilestoneRow>;
  current(teamId: string): Promise<CycleRow | null>;
  previous(teamId: string): Promise<CycleRow | null>;
  running(): Promise<CycleRow[]>;
}

export const tracker = service("tracker", (ctx: Context) => {
  const { db, issues, identifiers, history, ids, clock, person, authorize, events } = ctx;
  const teams = (): Teams => ctx.modules.teams as Teams;
  const planning = (): Planning => ctx.modules.planning as Planning;

  const self = {
    teams,
    planning,
    /**
     * Checks the cycle, project and milestone asked for an issue of this team: a cycle of the
     * team not completed, a project the team is in, a milestone of that project.
     */
    async checkPlan(
      team: TeamRow,
      plan: { cycleId?: string | null; projectId?: string | null; milestoneId?: string | null },
      current: { projectId: string | null },
    ) {
      if (plan.cycleId) {
        const cycle = await planning().cycle(plan.cycleId);
        if (cycle.teamId !== team.id)
          throw domainError("INVALID_INPUT", `The cycle is not one of the team ${team.key}.`);
        if (cycle.completedAt || cycle.endsAt <= clock.now())
          throw domainError("CONFLICT", "The cycle is over; pick the current or an upcoming one.");
      }
      const projectId = plan.projectId === undefined ? current.projectId : plan.projectId;
      if (plan.projectId) {
        const project = await planning().project(plan.projectId);
        if (!project.teamIds.includes(team.id))
          throw domainError(
            "CONFLICT",
            `The project ${project.name} does not include the team ${team.key}.`,
          );
        if (project.archivedAt)
          throw domainError("CONFLICT", `The project ${project.name} is archived.`);
      }
      if (plan.milestoneId) {
        const milestone = await planning().milestone(plan.milestoneId);
        if (milestone.projectId !== projectId)
          throw domainError("CONFLICT", "The milestone is not one of the issue's project.");
      }
    },
    /** The cycle a started or done issue without cycle joins, when the team says so. */
    async autoCycle(team: TeamRow, issue: IssueRow): Promise<IssueRow> {
      const { enabled, autoAdd } = team.settings.cycles;
      if (!enabled || !autoAdd || issue.cycleId !== null) return issue;
      if (issue.family !== "started" && issue.family !== "completed") return issue;
      const cycle =
        (await planning().current(team.id)) ??
        (issue.family === "completed" ? await planning().previous(team.id) : null);
      return cycle ? Issue.create({ ...issue, cycleId: cycle.id }) : issue;
    },
    /** An issue by id or key (OPS-142, or a key it held before), or NOT_FOUND. */
    async find(ref: string): Promise<IssueRow> {
      if (IssueKey.looksLike("", ref)) {
        const key = await identifiers.find(ref.trim().toUpperCase());
        if (key !== null) return issues.get(key.issueId);
      }
      return issues.get(ref);
    },
    /** The issue and its team, once the person may read it. */
    async readable(ref: string): Promise<{ issue: IssueRow; team: TeamRow }> {
      const issue = await self.find(ref);
      const team = await teams().team(issue.teamId);
      authorize("team.read", team);
      return { issue, team };
    },
    /** The issue and its team, once the person may change it. */
    async writable(ref: string): Promise<{ issue: IssueRow; team: TeamRow }> {
      const issue = await self.find(ref);
      const team = await teams().team(issue.teamId);
      authorize("team.file", team);
      return { issue, team };
    },
    /** Ids of the teams the person can read. */
    async readableTeamIds(): Promise<string[]> {
      return (await teams().all())
        .filter((t) => !t.private || t.memberIds.includes(person.id) || person.has("admin"))
        .map((t) => t.id);
    },
    /** The next free number of a team, and its key, taken for good. */
    async takeKey(team: TeamRow, issueId: string): Promise<{ number: number; key: string }> {
      const last = (await db
        .selectFrom("identifiers")
        .select((eb: any) => eb.fn.max("number").as("n"))
        .where("teamId", "=", team.id)
        .executeTakeFirst()) as { n: number | null } | undefined;
      const number = Number(last?.n ?? 0) + 1;
      const key = IssueKey.of("", team.key, number);
      await identifiers.insert({ id: key, issueId, teamId: team.id, number });
      return { number, key };
    },
    /** A sort order after every issue of the team. */
    async lastSortOrder(teamId: string): Promise<number> {
      const last = (await db
        .selectFrom("issues")
        .select((eb: any) => eb.fn.max("sortOrder").as("n"))
        .where("teamId", "=", teamId)
        .executeTakeFirst()) as { n: number | null } | undefined;
      return Number(last?.n ?? 0) + SPACING;
    },
    /** Labels the team's issues may carry, one per group; archived ones only if kept. */
    async checkLabels(team: TeamRow, labelIds: readonly string[], kept: readonly string[] = []) {
      const found = await teams().labels(labelIds);
      const groups = new Set<string>();
      for (const id of labelIds) {
        const label = found.find((l) => l.id === id);
        if (!label || label.isGroup || (label.teamId !== null && label.teamId !== team.id))
          throw domainError("INVALID_INPUT", `The label ${id} is not one of the team ${team.key}.`);
        if (label.archivedAt && !kept.includes(id))
          throw domainError("CONFLICT", `The label ${label.name} is archived.`);
        if (label.parentId !== null) {
          if (groups.has(label.parentId))
            throw domainError("CONFLICT", "An issue carries one label of a group at most.");
          groups.add(label.parentId);
        }
      }
    },
    checkEstimate(team: TeamRow, estimate: number | null) {
      const { scale, allowZero } = team.settings.estimates;
      if (estimate !== null && !Estimate.fits(estimate, scale, allowZero))
        throw domainError(
          "INVALID_INPUT",
          `The team ${team.key} does not estimate ${estimate} (${scale}).`,
        );
    },
    /**
     * The id of a parent given by id or key, once it is readable and is not the issue or one
     * of its sub-issues; null stays null.
     */
    async checkParent(issueId: string, parentRef: string | null): Promise<string | null> {
      if (parentRef === null) return null;
      const parent: IssueRow = await self.find(parentRef);
      authorize("team.read", await teams().team(parent.teamId));
      let current: IssueRow | null = parent;
      for (let depth = 0; current !== null; depth += 1) {
        if (current.id === issueId)
          throw domainError("CONFLICT", "An issue cannot be under itself.");
        if (depth >= MAX_DEPTH)
          throw domainError("CONFLICT", `Sub-issues go ${MAX_DEPTH} levels deep.`);
        current = current.parentId === null ? null : await issues.get(current.parentId);
      }
      return parent.id;
    },
    /** A status of the team, by id; NOT_FOUND or INVALID_INPUT otherwise. */
    async statusOf(team: TeamRow, statusId: string): Promise<StatusRow> {
      const status = await teams().status(statusId);
      if (status.teamId !== team.id)
        throw domainError(
          "INVALID_INPUT",
          `The status ${statusId} is not one of the team ${team.key}.`,
        );
      return status;
    },
    /** The first status of a family in the team's workflow. */
    async firstOf(team: TeamRow, family: string): Promise<StatusRow> {
      const status = (await teams().statuses(team.id)).find((s) => s.family === family);
      if (!status) throw domainError("CONFLICT", `The team ${team.key} has no ${family} status.`);
      return status;
    },
    /**
     * A cycle now: scope, started and done, in points when the team estimates (an issue
     * without estimate counts 1 point, as in Linear) and in issues otherwise.
     */
    async measure(
      cycle: CycleRow,
    ): Promise<{ unit: "points" | "issues"; scope: number; started: number; completed: number }> {
      const team = await teams().team(cycle.teamId);
      const points = team.settings.estimates.scale !== "none";
      const rows = (await db
        .selectFrom("issues")
        .select(["family", "estimate"])
        .where("cycleId", "=", cycle.id)
        .where("trashedAt", "is", null)
        .where("family", "not in", ["triage", "canceled", "duplicate"])
        .execute()) as { family: string; estimate: number | null }[];
      const weight = (r: { estimate: number | null }) => (points ? (r.estimate ?? 1) : 1);
      const sum = (pick: (r: { family: string }) => boolean) =>
        rows.filter(pick).reduce((total, r) => total + weight(r), 0);
      return {
        unit: points ? "points" : "issues",
        scope: sum(() => true),
        started: sum((r) => r.family === "started"),
        completed: sum((r) => r.family === "completed"),
      };
    },
    async record(
      issueId: string,
      kind: HistoryEntryRow["kind"],
      changes: Change[] = [],
    ): Promise<void> {
      await history.insert(
        HistoryEntry.create({
          id: ids.next("ih"),
          issueId,
          actorId: person.id,
          at: clock.now(),
          kind,
          changes,
        }),
      );
    },
    /** Saves a changed issue: history, a new assignee following it, the event for the inbox. */
    /**
     * The SLA of an issue after a change of priority, labels or due date, when its team has
     * SLAs on: the first rule that fits starts (or keeps) the clock; a due date or no rule
     * takes the SLA away. A closed issue keeps its outcome.
     */
    async serviceLevel(team: TeamRow | null, before: IssueRow | null, next: IssueRow) {
      const moved =
        before === null ||
        before.priority !== next.priority ||
        before.dueDate !== next.dueDate ||
        JSON.stringify(before.labelIds) !== JSON.stringify(next.labelIds);
      if (!moved || Issue.isClosed(next)) return next;
      const owner = team ?? (await teams().team(next.teamId));
      const { sla } = owner.settings;
      const rule = sla.enabled ? ServiceLevel.ruleFor(next, sla.rules) : null;
      if (next.dueDate !== null || rule === null)
        return next.sla && next.sla.outcome === null ? Issue.create({ ...next, sla: null }) : next;
      const startedAt = next.sla?.outcome === null ? next.sla.startedAt : clock.now();
      return Issue.create({
        ...next,
        sla: {
          startedAt,
          breachesAt: ServiceLevel.deadline(next, rule, startedAt, owner.settings.timezone),
          kind: rule.hours !== null ? "hours" : "businessDays",
          outcome: null,
          notifiedAt: null,
        },
      });
    },
    async save(before: IssueRow, changed: IssueRow, kind: HistoryEntryRow["kind"] = "updated") {
      const after = await self.serviceLevel(null, before, changed);
      const changes = Issue.diff(before, after);
      if (changes.length === 0 && kind === "updated") return before;
      const watched =
        after.assigneeId !== null && after.assigneeId !== before.assigneeId
          ? Issue.subscribe(after, after.assigneeId)
          : after;
      const saved: IssueRow = await issues.update(watched);
      await self.record(after.id, kind, changes);
      events.emit("issue.updated", {
        issueId: saved.id,
        key: saved.key,
        title: saved.title,
        actorId: person.id,
        changes,
        subscriberIds: saved.subscriberIds,
      });
      return saved;
    },
  };
  return self;
});
