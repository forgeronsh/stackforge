import { domainError, entity, z } from "@stackforge/sdk";

import { Priority } from "../value-objects/priority.vo.ts";

/** Families an issue can be in; the same as the statuses of the teams module. */
export const Family = z.enum([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);
export type FamilyValue = z.output<typeof Family>;
const CLOSED: readonly FamilyValue[] = ["completed", "canceled", "duplicate"];

/** A link to something outside the issue: a Helpdesk ticket, a CRM deal, a page, a URL. */
export const IssueLink = z.object({
  kind: z.enum(["helpdesk", "crm", "knowledge", "url", "file"]),
  label: z.string().trim().min(1).max(200),
  /** The id in the other app, or the URL. */
  ref: z.string().trim().min(1).max(2000),
});

/** Where the issue came from, when not typed in Tasks: a form, Claude, an API call, mail. */
export const IssueSource = z.object({
  kind: z.enum(["app", "form", "assistant", "api", "email", "recurring", "helpdesk"]),
  label: z.string().max(200),
  ref: z.string().max(200).nullable(),
});

/** The service level of an issue: when it started counting and when it breaches. */
export const IssueSla = z.object({
  startedAt: z.date(),
  breachesAt: z.date(),
  /** hours: calendar time; businessDays: Monday to Friday in the team's time zone. */
  kind: z.enum(["hours", "businessDays"]),
  /** Set when the issue closed: on time or late. */
  outcome: z.enum(["achieved", "failed"]).nullable(),
  /** When the people on the issue heard it was about to breach, or breached. */
  notifiedAt: z.date().nullable().default(null),
});

export const IssueFields = z.object({
  title: z.string().trim().min(1).max(255),
  description: z.string().max(100_000),
  priority: Priority,
  estimate: z.int().min(0).max(64).nullable(),
  assigneeId: z.string().nullable(),
  labelIds: z.array(z.string()).max(30),
  /** A calendar day, `2027-01-15`. An issue has a due date or an SLA, not both. */
  dueDate: z.iso.date().nullable(),
  parentId: z.string().nullable(),
  projectId: z.string().nullable(),
  milestoneId: z.string().nullable(),
  cycleId: z.string().nullable(),
  links: z.array(IssueLink).max(50),
});
export type IssueChanges = Partial<z.input<typeof IssueFields>>;

const IssueSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  number: z.int().min(1),
  /** Team key and number, OPS-142; follows the team when its key changes. */
  key: z.string(),
  ...IssueFields.shape,
  statusId: z.string(),
  /** The family of the status, kept here so lists filter without the teams module. */
  family: Family,
  creatorId: z.string(),
  subscriberIds: z.array(z.string()),
  /** Manual order in lists: smaller first. */
  sortOrder: z.number(),
  source: IssueSource.nullable(),
  sla: IssueSla.nullable(),
  duplicateOfId: z.string().nullable(),
  /** Out of triage until this moment (snoozed). */
  snoozedUntil: z.date().nullable(),
  startedAt: z.date().nullable(),
  completedAt: z.date().nullable(),
  canceledAt: z.date().nullable(),
  archivedAt: z.date().nullable(),
  trashedAt: z.date().nullable(),
});

export type IssueRow = Readonly<z.output<typeof IssueSchema>>;

const make = (values: z.input<typeof IssueSchema>): IssueRow =>
  Object.freeze(IssueSchema.parse(values));

/** The fields whose changes the history keeps and the inbox reports. */
export const TRACKED = [
  "title",
  "description",
  "statusId",
  "priority",
  "estimate",
  "assigneeId",
  "labelIds",
  "dueDate",
  "parentId",
  "projectId",
  "milestoneId",
  "cycleId",
  "teamId",
  "links",
] as const;
export type Change = { field: string; from: unknown; to: unknown };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const Issue = entity("Issue", IssueSchema, {
  edit(issue, changes: IssueChanges): IssueRow {
    if (issue.trashedAt) throw domainError("CONFLICT", "Restore the issue before changing it.");
    // A key left undefined keeps the current value.
    const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    const next = make({ ...issue, ...given });
    if (next.parentId === next.id) throw domainError("CONFLICT", "An issue is not its own parent.");
    if (next.dueDate !== null && next.sla !== null && changes.dueDate) {
      // A due date replaces the SLA, as in Linear.
      return make({ ...next, sla: null });
    }
    return make({ ...next, labelIds: [...new Set(next.labelIds)] });
  },
  /** Into a status; the timestamps of the family follow, and closing settles the SLA. */
  setStatus(issue, status: { id: string; family: FamilyValue }, now: Date): IssueRow {
    if (status.id === issue.statusId) return issue;
    const closed = CLOSED.includes(status.family);
    const started = status.family === "started" || status.family === "completed";
    const sla =
      issue.sla && closed && issue.sla.outcome === null
        ? { ...issue.sla, outcome: now <= issue.sla.breachesAt ? "achieved" : "failed" }
        : issue.sla && !closed
          ? { ...issue.sla, outcome: null }
          : issue.sla;
    return make({
      ...issue,
      statusId: status.id,
      family: status.family,
      startedAt: started ? (issue.startedAt ?? now) : null,
      completedAt: status.family === "completed" ? now : null,
      canceledAt: status.family === "canceled" || status.family === "duplicate" ? now : null,
      snoozedUntil: status.family === "triage" ? issue.snoozedUntil : null,
      duplicateOfId: status.family === "duplicate" ? issue.duplicateOfId : null,
      sla: sla as IssueRow["sla"],
    });
  },
  isClosed(issue): boolean {
    return CLOSED.includes(issue.family);
  },
  /** Following it: the inbox tells them what changes. */
  subscribe(issue, personId: string, on = true): IssueRow {
    const has = issue.subscriberIds.includes(personId);
    if (on === has) return issue;
    return make({
      ...issue,
      subscriberIds: on
        ? [...issue.subscriberIds, personId]
        : issue.subscriberIds.filter((id) => id !== personId),
    });
  },
  archive(issue, now: Date): IssueRow {
    return issue.archivedAt ? issue : make({ ...issue, archivedAt: now });
  },
  unarchive(issue): IssueRow {
    return make({ ...issue, archivedAt: null });
  },
  trash(issue, now: Date): IssueRow {
    return issue.trashedAt ? issue : make({ ...issue, trashedAt: now });
  },
  untrash(issue): IssueRow {
    return make({ ...issue, trashedAt: null });
  },
  /** What changed between two versions, field by field, among the tracked ones. */
  diff(before, after: IssueRow): Change[] {
    return TRACKED.filter((f) => !same(before[f], after[f])).map((field) => ({
      field,
      from: before[field],
      to: after[field],
    }));
  },
});
