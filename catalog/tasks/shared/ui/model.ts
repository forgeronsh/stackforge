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
export type Tab = "all" | "active" | "backlog";

export interface Filter {
  assigneeIds: readonly string[];
  priorities: readonly number[];
  labelIds: readonly string[];
  projectIds: readonly string[];
  statusNames: readonly string[];
}

export const NO_FILTER: Filter = {
  assigneeIds: [],
  priorities: [],
  labelIds: [],
  projectIds: [],
  statusNames: [],
};

/** Stands for "nobody" or "no project" among the ids of a filter. */
export const NONE = "none";

export const filterCount = (f: Filter) => Object.values(f).filter((v) => v.length > 0).length;

export function narrow<T extends IssueLike>(
  issues: readonly T[],
  options: {
    tab?: Tab;
    filter?: Filter;
    completed?: boolean;
    subIssues?: boolean;
    statuses?: readonly StatusLike[];
  },
): T[] {
  const { tab = "all", filter = NO_FILTER, completed = true, subIssues = true } = options;
  const names = new Map((options.statuses ?? []).map((s) => [s.id, s.name]));
  const has = <V>(wanted: readonly V[], value: V) => wanted.length === 0 || wanted.includes(value);
  return issues.filter(
    (i) =>
      (tab !== "active" || i.family === "unstarted" || i.family === "started") &&
      (tab !== "backlog" || i.family === "backlog") &&
      (completed || !isClosed(i.family)) &&
      (subIssues || i.parentId === null) &&
      has(filter.assigneeIds, i.assigneeId ?? NONE) &&
      has(filter.priorities, i.priority) &&
      has(filter.projectIds, i.projectId ?? NONE) &&
      has(filter.statusNames, names.get(i.statusId) ?? "") &&
      (filter.labelIds.length === 0 || filter.labelIds.some((l) => i.labelIds.includes(l))),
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

/** A calendar day, short: 3 Jan. */
export const shortDay = (day: string) =>
  new Date(`${day.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });

/** A moment: 3 Jan, 14:05. */
export const moment = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
