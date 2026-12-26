// How lists of issues are grouped, ordered and narrowed: pure functions, so that every page
// that shows issues behaves alike and the tests need no screen.

export interface IssueLike {
  id: string;
  key: string;
  title: string;
  teamId: string;
  family: string;
  statusId: string;
  priority: number;
  assigneeId: string | null;
  dueDate: string | null;
  labelIds: readonly string[];
  projectId: string | null;
  cycleId: string | null;
  estimate: number | null;
  parentId: string | null;
  sortOrder: number;
}

export interface StatusLike {
  id: string;
  teamId: string;
  name: string;
  family: string;
}

export interface Named {
  id: string;
  name: string;
}

type Glyph = "backlog" | "todo" | "progress" | "review" | "done" | "canceled";

/** The glyph of a status family; `review` when the status is named like one. */
export function glyphOf(family: string, statusName = ""): Glyph {
  if (family === "unstarted") return "todo";
  if (family === "started") return /review/i.test(statusName) ? "review" : "progress";
  if (family === "completed") return "done";
  if (family === "canceled" || family === "duplicate") return "canceled";
  return "backlog";
}

export const PRIORITIES = ["No priority", "Urgent", "High", "Medium", "Low"] as const;

/** The order statuses are read in: work in hand first, what is closed last. */
const FAMILY_ORDER = [
  "started",
  "unstarted",
  "backlog",
  "triage",
  "completed",
  "canceled",
  "duplicate",
];

export const isClosed = (family: string) =>
  family === "completed" || family === "canceled" || family === "duplicate";

export type Grouping = "status" | "assignee" | "project" | "priority" | "none";
export type Ordering = "manual" | "priority" | "due" | "title";
export interface Filter {
  assigneeIds: readonly string[];
  priorities: readonly number[];
  labelIds: readonly string[];
  projectIds: readonly string[];
  statusNames: readonly string[];
}

/** Stands for "nobody" or "no project" among the ids of a filter. */
export const NONE = "none";

/** The filter behind the values a person ticked, field by field. */
export const toFilter = (values: Readonly<Record<string, readonly string[]>>): Filter => ({
  assigneeIds: values.assigneeIds ?? [],
  priorities: (values.priorities ?? []).map(Number),
  labelIds: values.labelIds ?? [],
  projectIds: values.projectIds ?? [],
  statusNames: values.statusNames ?? [],
});

export function narrow<T extends IssueLike>(
  issues: readonly T[],
  filter: Filter,
  statuses: readonly StatusLike[] = [],
): T[] {
  const names = new Map(statuses.map((s) => [s.id, s.name]));
  const has = <V>(wanted: readonly V[], value: V) => wanted.length === 0 || wanted.includes(value);
  return issues.filter(
    (i) =>
      has(filter.assigneeIds, i.assigneeId ?? NONE) &&
      has(filter.priorities, i.priority) &&
      has(filter.projectIds, i.projectId ?? NONE) &&
      has(filter.statusNames, names.get(i.statusId) ?? "") &&
      (filter.labelIds.length === 0 || filter.labelIds.some((l) => i.labelIds.includes(l))),
  );
}

/** A change drawn before the server has answered; `hidden` takes the issue off the lists. */
export interface Patch {
  token: number;
  ids: readonly string[];
  change: Partial<IssueLike> & { hidden?: boolean };
}

/** The issues with the changes under way on them, the latest winning. */
export function overlay<T extends { id: string }>(
  issues: readonly T[],
  patches: readonly Patch[],
): T[] {
  if (patches.length === 0) return [...issues];
  return issues.flatMap((issue) => {
    let next: T & { hidden?: boolean } = issue;
    for (const patch of patches)
      if (patch.ids.includes(issue.id)) next = { ...next, ...patch.change };
    return next.hidden ? [] : [next];
  });
}

/** The parts of a person's own work, most pressing first; a part without issues is left out. */
export function myDay<T extends IssueLike & { completedAt: string | null }>(
  issues: readonly T[],
  options: { waiting: ReadonlySet<string>; now: string; closed: boolean },
): { label: string; issues: T[] }[] {
  const { waiting, now, closed } = options;
  const parts: Record<string, T[]> = {
    "Needs you now": [],
    "In progress": [],
    "Up next": [],
    "Waiting for someone": [],
    "Done this week": [],
  };
  const weekAgo = new Date(Date.parse(now) - 7 * 86_400_000).toISOString();
  for (const issue of issues) {
    if (isClosed(issue.family)) {
      if (closed && issue.completedAt !== null && issue.completedAt >= weekAgo)
        parts["Done this week"]!.push(issue);
    } else if (waiting.has(issue.id)) parts["Waiting for someone"]!.push(issue);
    else if ((issue.dueDate !== null && issue.dueDate <= now.slice(0, 10)) || issue.priority === 1)
      parts["Needs you now"]!.push(issue);
    else if (issue.family === "started") parts["In progress"]!.push(issue);
    else parts["Up next"]!.push(issue);
  }
  return Object.entries(parts)
    .filter(([, list]) => list.length > 0)
    .map(([label, list]) => ({
      label,
      issues: arrange(list, label === "Needs you now" ? "due" : "priority"),
    }));
}

/** Done and total sub-issues, by the id of their parent; canceled ones are out. */
export function subCounts(
  issues: readonly IssueLike[],
): Map<string, { done: number; total: number }> {
  const counts = new Map<string, { done: number; total: number }>();
  for (const { parentId, family } of issues) {
    if (parentId === null || (isClosed(family) && family !== "completed")) continue;
    const count = counts.get(parentId) ?? { done: 0, total: 0 };
    count.total += 1;
    if (family === "completed") count.done += 1;
    counts.set(parentId, count);
  }
  return counts;
}

const wordsOf = (title: string) =>
  title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 4);

/** An open issue that says nearly the same: two long words in common, or the only one there is. */
export function twinOf<T extends IssueLike>(
  title: string,
  issues: readonly T[],
  self = "",
): T | null {
  const words = [...new Set(wordsOf(title))];
  if (words.length === 0) return null;
  const common = (other: T) => {
    const theirs = wordsOf(other.title);
    return words.filter((w) => theirs.includes(w)).length;
  };
  return (
    issues.find(
      (i) =>
        i.id !== self &&
        i.family !== "triage" &&
        !isClosed(i.family) &&
        common(i) >= Math.min(2, words.length),
    ) ?? null
  );
}

/** Urgent first, no priority last; a due date before none. The manual order breaks ties. */
export function arrange<T extends IssueLike>(issues: readonly T[], ordering: Ordering): T[] {
  const rank = (p: number) => (p === 0 ? 5 : p);
  const manual = (a: T, b: T) => a.sortOrder - b.sortOrder;
  return [...issues].sort((a, b) => {
    if (ordering === "priority") return rank(a.priority) - rank(b.priority) || manual(a, b);
    if (ordering === "due")
      return (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || manual(a, b);
    if (ordering === "title") return a.title.localeCompare(b.title);
    return manual(a, b);
  });
}

export interface Group<T> {
  key: string;
  label: string;
  /** Set for the groups of a grouping by status. */
  family?: string;
  issues: T[];
}

/** One group per status name (teams share "Todo"), in the order of the workflow. */
function byStatus<T extends IssueLike>(issues: readonly T[], statuses: readonly StatusLike[]) {
  const named = new Map(statuses.map((s) => [s.id, s]));
  const groups = new Map<string, Group<T>>();
  for (const s of statuses)
    groups.set(s.name, { key: s.name, label: s.name, family: s.family, issues: [] });
  for (const issue of issues) {
    const name = named.get(issue.statusId)?.name ?? issue.family;
    const group = groups.get(name) ?? {
      key: name,
      label: name,
      family: issue.family,
      issues: [],
    };
    group.issues.push(issue);
    groups.set(name, group);
  }
  // Sorting keeps the workflow order of the statuses inside a family.
  return [...groups.values()].sort(
    (a, b) => FAMILY_ORDER.indexOf(a.family ?? "") - FAMILY_ORDER.indexOf(b.family ?? ""),
  );
}

export function group<T extends IssueLike>(
  issues: readonly T[],
  grouping: Grouping,
  names: {
    statuses: readonly StatusLike[];
    person: (id: string) => string;
    projects: readonly Named[];
  },
): Group<T>[] {
  if (grouping === "none") return [{ key: "all", label: "All", issues: [...issues] }];
  if (grouping === "status")
    return byStatus(issues, names.statuses).filter((g) => g.issues.length > 0);
  const groups = new Map<string, Group<T>>();
  const add = (key: string, label: string, issue: T) => {
    const g = groups.get(key) ?? { key, label, issues: [] };
    g.issues.push(issue);
    groups.set(key, g);
  };
  const project = new Map(names.projects.map((p) => [p.id, p.name]));
  for (const issue of issues) {
    if (grouping === "assignee")
      add(
        issue.assigneeId ?? NONE,
        issue.assigneeId ? names.person(issue.assigneeId) : "No assignee",
        issue,
      );
    else if (grouping === "project")
      add(issue.projectId ?? NONE, project.get(issue.projectId ?? "") ?? "No project", issue);
    else add(String(issue.priority), PRIORITIES[issue.priority] ?? "No priority", issue);
  }
  const all = [...groups.values()];
  if (grouping === "priority")
    return all.sort((a, b) => (Number(a.key) || 5) - (Number(b.key) || 5));
  return all.sort(
    (a, b) => Number(a.key === NONE) - Number(b.key === NONE) || a.label.localeCompare(b.label),
  );
}

export const today = () => new Date().toISOString().slice(0, 10);

/** The calendar day of a moment in a time zone: a cycle starts at midnight where its team is. */
export const dayIn = (at: string | number, timeZone: string) =>
  new Date(at).toLocaleDateString("en-CA", { timeZone });

/** A calendar day, short: 3 Jan. */
export const shortDay = (day: string) =>
  new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });

/** A day as people say it: Today, Tomorrow, or 3 Jan. */
export function nearDay(day: string, now = today()): string {
  const days = Math.round((Date.parse(day.slice(0, 10)) - Date.parse(now)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  return shortDay(day);
}

/** How long ago, short: 12 min, 3 h, Yesterday, 3 Jan. */
export function ago(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return nearDay(at, new Date(now).toISOString().slice(0, 10));
}

export interface SlaLike {
  breachesAt: string;
  outcome: "achieved" | "failed" | null;
}

/** The time left to solve an issue, and whether to worry; nothing once it is closed. */
export function timeLeft(
  sla: SlaLike | null,
  now = Date.now(),
): { text: string; late: boolean; soon: boolean } | null {
  if (!sla || sla.outcome !== null) return null;
  const minutes = Math.round((Date.parse(sla.breachesAt) - now) / 60_000);
  const size = Math.abs(minutes);
  const long =
    size < 60
      ? `${size} min`
      : size < 48 * 60
        ? `${Math.floor(size / 60)} h`
        : `${Math.floor(size / 1440)} days`;
  return minutes < 0
    ? { text: `${long} late`, late: true, soon: false }
    : { text: `${long} left`, late: false, soon: minutes < 4 * 60 };
}
