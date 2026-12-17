// How an issue shows in a list, on a board, and the marks it shares: its status glyph from its
// family, its priority bars, its due date, its assignee. Pages pass issues as the queries give
// them; only the fields read here are named.
import { Avatar, PriorityGlyph, StatusGlyph } from "@forgeron/ui";
import { Link } from "@stackforge/sdk/pages";
import type { ReactNode } from "react";

/** The fields of an issue the lists read. */
export interface IssueLike {
  id: string;
  key: string;
  title: string;
  family: string;
  statusId: string;
  priority: number;
  assigneeId: string | null;
  dueDate: string | null;
  labelIds: readonly string[];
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

const FAMILY_NAMES: Record<string, string> = {
  triage: "Triage",
  backlog: "Backlog",
  unstarted: "Todo",
  started: "In progress",
  completed: "Done",
  canceled: "Canceled",
  duplicate: "Duplicate",
};

const FAMILY_ORDER = [
  "started",
  "unstarted",
  "backlog",
  "triage",
  "completed",
  "canceled",
  "duplicate",
];

const today = () => new Date().toISOString().slice(0, 10);

/** A due date, short, in red once it has passed. */
export function Due(props: { date: string | null }) {
  if (!props.date) return null;
  const late = props.date < today();
  const label = new Date(`${props.date}T12:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
  return <span className={late ? "tk-due-late" : undefined}>{label}</span>;
}

function Who(props: { id: string | null }) {
  return props.id ? (
    <Avatar name={props.id} size={18} />
  ) : (
    <Avatar name="Nobody" size={18} variant="empty" />
  );
}

/** One issue on one line: status, key, title, then due date, priority and assignee. */
export function IssueRow(props: { issue: IssueLike; status?: string; extra?: ReactNode }) {
  const { issue } = props;
  return (
    <Link to={`/issues/${issue.key}`} className="tk-row">
      <StatusGlyph status={glyphOf(issue.family, props.status)} size={14} />
      <span className="tk-key">{issue.key}</span>
      <span className="tk-title">{issue.title}</span>
      <span className="tk-meta">
        {props.extra}
        <Due date={issue.dueDate} />
        <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={14} />
        <Who id={issue.assigneeId} />
      </span>
    </Link>
  );
}

/** Issues grouped by status family, in workflow order; empty families are left out. */
export function IssueGroups(props: { issues: readonly IssueLike[] }) {
  return (
    <>
      {FAMILY_ORDER.map((family) => {
        const rows = props.issues.filter((i) => i.family === family);
        if (rows.length === 0) return null;
        return (
          <section key={family}>
            <div className="tk-group">
              <StatusGlyph status={glyphOf(family)} size={14} />
              {FAMILY_NAMES[family]}
              <span className="tk-count">{rows.length}</span>
            </div>
            {rows.map((issue) => (
              <IssueRow key={issue.id} issue={issue} />
            ))}
          </section>
        );
      })}
    </>
  );
}

/** The same issues as columns, one per status family. */
export function IssueBoard(props: { issues: readonly IssueLike[] }) {
  const families = FAMILY_ORDER.filter(
    (f) => !["triage", "duplicate"].includes(f) || props.issues.some((i) => i.family === f),
  );
  return (
    <div className="tk-board">
      {families.map((family) => {
        const cards = props.issues.filter((i) => i.family === family);
        return (
          <div key={family} className="tk-column">
            <header>
              <StatusGlyph status={glyphOf(family)} size={14} />
              {FAMILY_NAMES[family]}
              <span className="tk-count">{cards.length}</span>
            </header>
            {cards.map((issue) => (
              <Link key={issue.id} to={`/issues/${issue.key}`} className="tk-card">
                <span className="tk-key">{issue.key}</span>
                <span>{issue.title}</span>
                <span className="tk-meta">
                  <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={14} />
                  <Due date={issue.dueDate} />
                  <span style={{ marginLeft: "auto" }}>
                    <Who id={issue.assigneeId} />
                  </span>
                </span>
              </Link>
            ))}
          </div>
        );
      })}
    </div>
  );
}
