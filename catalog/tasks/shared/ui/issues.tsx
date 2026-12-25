// How issues show: one line in a list, grouped and selectable, or cards in the columns of a
// board that drag from one status to the next.
import { BoxIcon, Calendar01Icon, Cancel01Icon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { PriorityGlyph, StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { Checkbox } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { Count } from "@stackforge/ui/trame-marks";
import { Link, navigate } from "@stackforge/sdk/pages";
import { useContext, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

import { CatalogContext } from "./catalog.ts";
import {
  glyphOf,
  group,
  PRIORITIES,
  shortDay,
  today,
  type Grouping,
  type IssueLike,
} from "./model.ts";
import { PeopleContext, Who } from "./people.tsx";

export type { IssueLike } from "./model.ts";

const level = (priority: number) => priority as PriorityLevel;

/** A due date, short, in the danger tone once it has passed on an open issue. */
export function Due(props: { date: string | null; closed?: boolean }) {
  if (!props.date) return null;
  const late = !props.closed && props.date < today();
  return (
    <Badge variant="outline" icon={Calendar01Icon} {...(late ? { tone: "danger" as const } : {})}>
      {shortDay(props.date)}
    </Badge>
  );
}

/** A label: its name after a square of its colour. */
function Label(props: { id: string }) {
  const label = useContext(CatalogContext).labels.find((l) => l.id === props.id);
  if (!label) return null;
  return (
    <Badge variant="outline" className="tk-label">
      <i className="tk-swatch" style={{ "--c": label.color } as CSSProperties} />
      {label.name}
    </Badge>
  );
}

const closed = (family: string) => family === "completed" || family === "canceled";

/** One issue on one line, the kit's issue row: priority, key, status, title, then its marks. */
export function IssueRow(props: {
  issue: IssueLike;
  extra?: ReactNode;
  selected?: boolean;
  onSelect?: (() => void) | undefined;
}) {
  const { issue } = props;
  const catalog = useContext(CatalogContext);
  const status = catalog.statuses.find((s) => s.id === issue.statusId);
  const project = catalog.projects.find((p) => p.id === issue.projectId);
  const to = `/issues/${issue.key}`;
  // The whole line opens the issue; its own controls and its link keep their clicks.
  const open = (event: MouseEvent) => {
    if (!(event.target as Element).closest("a, button, input, label")) navigate(to);
  };
  return (
    <div className={props.selected ? "fg-irow tk-row fg-sel" : "fg-irow tk-row"} onClick={open}>
      {props.onSelect ? (
        <span className="tk-check">
          <Checkbox
            label=""
            aria-label={`Select ${issue.key}`}
            checked={Boolean(props.selected)}
            onChange={props.onSelect}
          />
        </span>
      ) : (
        <span aria-hidden="true" />
      )}
      <PriorityGlyph level={level(issue.priority)} size={12} />
      <span className="fg-irow-id">{issue.key}</span>
      <StatusGlyph status={glyphOf(issue.family, status?.name)} size={12} />
      <Link to={to} className="fg-irow-t">
        {issue.title}
      </Link>
      <span className="fg-irow-meta">
        {props.extra}
        {issue.labelIds.map((id) => (
          <Label key={id} id={id} />
        ))}
        {project ? (
          <Badge variant="outline" icon={BoxIcon} className="tk-project">
            {project.name}
          </Badge>
        ) : null}
        <Due date={issue.dueDate} closed={closed(issue.family)} />
        <Who id={issue.assigneeId} />
      </span>
    </div>
  );
}

interface BulkChange {
  family?: "backlog" | "unstarted" | "started" | "completed" | "canceled";
  priority?: number;
  assigneeId?: string | null;
  projectId?: string | null;
}

const FAMILIES = [
  ["backlog", "Backlog"],
  ["unstarted", "Todo"],
  ["started", "In progress"],
  ["completed", "Done"],
  ["canceled", "Canceled"],
] as const;

function Choice(props: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>
        {props.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top">{props.children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What can be done to the selected issues at once. */
function BulkBar(props: {
  count: number;
  busy: boolean;
  onClear: () => void;
  onChange: (change: BulkChange) => void;
  onArchive: () => void;
}) {
  const people = useContext(PeopleContext);
  const { projects } = useContext(CatalogContext);
  return (
    <div className="tk-bulk fg-slab" role="toolbar" aria-label="Selected issues">
      <span>
        <b>{props.count}</b> selected
      </span>
      <Button size="sm" variant="ghost" aria-label="Clear the selection" onClick={props.onClear}>
        <Icon icon={Cancel01Icon} size={12} variant="mono" />
      </Button>
      <Choice label="Status">
        {FAMILIES.map(([family, label]) => (
          <DropdownMenuItem key={family} onClick={() => props.onChange({ family })}>
            {label}
          </DropdownMenuItem>
        ))}
      </Choice>
      <Choice label="Priority">
        {PRIORITIES.map((label, priority) => (
          <DropdownMenuItem key={label} onClick={() => props.onChange({ priority })}>
            {label}
          </DropdownMenuItem>
        ))}
      </Choice>
      <Choice label="Assignee">
        <DropdownMenuItem onClick={() => props.onChange({ assigneeId: null })}>
          No assignee
        </DropdownMenuItem>
        {people.list.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => props.onChange({ assigneeId: p.id })}>
            {p.name}
          </DropdownMenuItem>
        ))}
      </Choice>
      {projects.length > 0 ? (
        <Choice label="Project">
          <DropdownMenuItem onClick={() => props.onChange({ projectId: null })}>
            No project
          </DropdownMenuItem>
          {projects.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => props.onChange({ projectId: p.id })}>
              {p.name}
            </DropdownMenuItem>
          ))}
        </Choice>
      ) : null}
      <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onArchive}>
        Archive
      </Button>
    </div>
  );
}

export interface Selection {
  busy: boolean;
  change: (ids: string[], change: BulkChange) => Promise<unknown>;
  archive: (ids: string[]) => Promise<unknown>;
}

/** Issues in groups that fold; with `selection`, ticked lines take the same change at once. */
export function IssueList(props: {
  issues: readonly IssueLike[];
  grouping?: Grouping;
  selection?: Selection;
}) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const flip = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  const groups = group(props.issues, props.grouping ?? "status", {
    statuses: catalog.statuses,
    person: (id) => people.name(id),
    projects: catalog.projects,
  });
  // Only what is still on screen is selected: a filter or another page drops the rest.
  const ids = props.issues.filter((i) => picked.has(i.id)).map((i) => i.id);
  const done = (work: Promise<unknown>) =>
    void work.then(
      () => setPicked(new Set()),
      () => {},
    );
  return (
    <>
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label}>
          {props.grouping === "none" ? null : (
            <button
              type="button"
              className="fg-grp-h tk-grp"
              aria-expanded={!folded.has(g.key)}
              onClick={() => setFolded(flip(folded, g.key))}
            >
              {g.family ? <StatusGlyph status={glyphOf(g.family, g.label)} size={12} /> : null}
              {g.label}
              <Count value={g.issues.length} />
            </button>
          )}
          {folded.has(g.key)
            ? null
            : g.issues.map((issue) => (
                <IssueRow
                  key={issue.id}
                  issue={issue}
                  selected={picked.has(issue.id)}
                  onSelect={props.selection ? () => setPicked(flip(picked, issue.id)) : undefined}
                />
              ))}
        </section>
      ))}
      {props.selection && ids.length > 0 ? (
        <BulkBar
          count={ids.length}
          busy={props.selection.busy}
          onClear={() => setPicked(new Set())}
          onChange={(change) => done(props.selection!.change(ids, change))}
          onArchive={() => done(props.selection!.archive(ids))}
        />
      ) : null}
    </>
  );
}

/**
 * The same issues as columns, one per status. A card dragged to another column takes the status
 * of that name in its own team, or the first one of the same family.
 */
export function IssueBoard(props: {
  issues: readonly IssueLike[];
  onMove?: (issue: IssueLike, statusId: string) => void;
}) {
  const catalog = useContext(CatalogContext);
  const [over, setOver] = useState<string | null>(null);
  const byStatus = group(props.issues, "status", {
    statuses: catalog.statuses,
    person: String,
    projects: [],
  });
  // The columns of the workflow stay, empty or not, so that a card has where to go.
  const teams = new Set(props.issues.map((i) => i.teamId));
  const columns = new Map<string, string>();
  for (const s of catalog.statuses) {
    if (teams.has(s.teamId) && !["triage", "duplicate", "canceled"].includes(s.family))
      columns.set(s.name, s.family);
  }
  for (const g of byStatus) columns.set(g.label, g.family ?? "");
  const order = catalog.statuses.map((s) => s.name);
  const names = [...columns.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));

  const drop = (name: string, id: string) => {
    setOver(null);
    const issue = props.issues.find((i) => i.id === id);
    if (!issue) return;
    const own = catalog.statuses.filter((s) => s.teamId === issue.teamId);
    const target =
      own.find((s) => s.name === name) ?? own.find((s) => s.family === columns.get(name));
    if (target && target.id !== issue.statusId) props.onMove?.(issue, target.id);
  };

  return (
    <div className="fg-kb tk-board" style={{ "--cols": names.length } as CSSProperties}>
      {names.map((name) => {
        const cards = byStatus.find((g) => g.label === name)?.issues ?? [];
        return (
          <div
            key={name}
            className="fg-kb-col"
            data-over={over === name ? "" : undefined}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(name);
            }}
            onDragLeave={() => setOver((o) => (o === name ? null : o))}
            onDrop={(event) => {
              event.preventDefault();
              drop(name, event.dataTransfer.getData("text/x-issue"));
            }}
          >
            <div className="fg-kb-h">
              <StatusGlyph status={glyphOf(columns.get(name) ?? "", name)} size={12} />
              {name}
              <span className="fg-kb-n">{cards.length}</span>
            </div>
            {cards.map((issue) => (
              <div
                key={issue.id}
                draggable={Boolean(props.onMove)}
                onDragStart={(event) => event.dataTransfer.setData("text/x-issue", issue.id)}
              >
                <Link to={`/issues/${issue.key}`} className="fg-kb-card">
                  <span className="fg-kb-card-top">
                    {issue.key}
                    <Who id={issue.assigneeId} />
                  </span>
                  <span className="fg-kb-card-t">{issue.title}</span>
                  <span className="fg-kb-card-meta">
                    <Badge
                      variant="outline"
                      className="fg-badge-glyph"
                      aria-label={PRIORITIES[issue.priority]}
                    >
                      <PriorityGlyph level={level(issue.priority)} size={12} />
                    </Badge>
                    <Due date={issue.dueDate} closed={closed(issue.family)} />
                    {issue.labelIds.slice(0, 2).map((id) => (
                      <Label key={id} id={id} />
                    ))}
                  </span>
                </Link>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
