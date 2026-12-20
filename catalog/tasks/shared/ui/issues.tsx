// How an issue shows in a list, on a board, and the marks it shares: its status glyph from its
// family, its priority bars, its due date, its assignee. Pages pass issues as the queries give
// them; only the fields read here are named.
import { Calendar01Icon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Badge } from "@stackforge/ui/badge";
import { Count } from "@stackforge/ui/trame-marks";
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";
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

/** A due date, short, as the kit's date badge: in the danger tone once it has passed. */
function Due(props: { date: string | null }) {
  if (!props.date) return null;
  const late = props.date < today();
  const label = new Date(`${props.date}T12:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
  return (
    <Badge variant="outline" icon={Calendar01Icon} {...(late ? { tone: "danger" as const } : {})}>
      {label}
    </Badge>
  );
}

function Who(props: { id: string | null }) {
  return props.id ? (
    <Avatar name={props.id} size={16} />
  ) : (
    <Avatar name="" size={16} variant="empty" />
  );
}

/** One issue on one line, the kit's issue row: priority, key, status, title, then its marks. */
export function IssueRow(props: { issue: IssueLike; status?: string; extra?: ReactNode }) {
  const { issue } = props;
  return (
    <Link to={`/issues/${issue.key}`} className="fg-irow">
      <span aria-hidden="true" />
      <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={12} />
      <span className="fg-irow-id">{issue.key}</span>
      <StatusGlyph status={glyphOf(issue.family, props.status)} size={12} />
      <span className="fg-irow-t">{issue.title}</span>
      <span className="fg-irow-meta">
        {props.extra}
        <Due date={issue.dueDate} />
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
          <section key={family} aria-label={FAMILY_NAMES[family]}>
            <div className="fg-grp-h">
              <StatusGlyph status={glyphOf(family)} size={12} />
              {FAMILY_NAMES[family]}
              <Count value={rows.length} />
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
    <div className="fg-kb">
      {families.map((family) => {
        const cards = props.issues.filter((i) => i.family === family);
        return (
          <div key={family} className="fg-kb-col">
            <div className="fg-kb-h">
              <StatusGlyph status={glyphOf(family)} size={12} />
              {FAMILY_NAMES[family]}
              <span className="fg-kb-n">{cards.length}</span>
            </div>
            {cards.map((issue) => (
              <Link key={issue.id} to={`/issues/${issue.key}`} className="fg-kb-card">
                <span className="fg-kb-card-top">
                  {issue.key}
                  <Who id={issue.assigneeId} />
                </span>
                <span className="fg-kb-card-t">{issue.title}</span>
                <span className="fg-kb-card-meta">
                  <Badge
                    variant="outline"
                    className="fg-badge-glyph"
                    aria-label={`Priority ${issue.priority}`}
                  >
                    <PriorityGlyph level={issue.priority as 0 | 1 | 2 | 3 | 4} size={12} />
                  </Badge>
                  <Due date={issue.dueDate} />
                </span>
              </Link>
            ))}
          </div>
        );
      })}
    </div>
  );
}
