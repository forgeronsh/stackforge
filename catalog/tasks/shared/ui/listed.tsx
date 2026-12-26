// A page made of issues: its filters, how it is displayed, the list or the board, and the issue
// opened beside it (`?i=OPS-12` in the address, so that it can be sent to someone).
import { BoxIcon, Flag01Icon, Tag01Icon, UserCircleIcon, ZapIcon } from "@forgeron/icons";
import {
  DisplayButton,
  EmptyView,
  FilterButton,
  FilterLine,
  type DisplayValue,
  type FilterField,
  type FilterValues,
} from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { PriorityGlyph, StatusGlyph } from "@stackforge/ui/glyphs";
import { navigate, useAction, useLocation, type InputOf } from "@stackforge/sdk/pages";
import { useContext, useState, type CSSProperties, type ReactNode } from "react";

import type { listIssues } from "../../modules/issues/queries/list-issues.query.ts";
import type { saveView } from "../../modules/views/index.ts";
import { IssueBoard } from "./board.tsx";
import { CatalogContext } from "./catalog.ts";
import { Side } from "./detail.tsx";
import { IssueList, level, type SubCounts } from "./issues.tsx";
import {
  arrange,
  glyphOf,
  isClosed,
  narrow,
  NONE,
  PRIORITIES,
  toFilter,
  type Grouping,
  type Ordering,
} from "./model.ts";
import { PeopleContext, Who } from "./people.tsx";
import { useTools, type Item } from "./use-tools.ts";

/** The most issues a page reads: past that it says that some are missing. */
export const MOST = 500;

const GROUPINGS = [
  { value: "status", label: "Status" },
  { value: "assignee", label: "Assignee" },
  { value: "priority", label: "Priority" },
  { value: "project", label: "Project" },
  { value: "none", label: "Nothing" },
] satisfies { value: Grouping; label: string }[];
const ORDERINGS = [
  { value: "priority", label: "Priority" },
  { value: "due", label: "Due date" },
  { value: "title", label: "Title" },
] satisfies { value: Ordering; label: string }[];
const MARKS = [
  { value: "id", label: "Number" },
  { value: "labels", label: "Labels" },
  { value: "due", label: "Due date" },
  { value: "project", label: "Project" },
  { value: "subs", label: "Sub-issues" },
  { value: "sla", label: "Time left" },
  { value: "owner", label: "Assignee" },
];
const DISPLAY: DisplayValue = {
  layout: "list",
  group: "status",
  order: "priority",
  closed: true,
  marks: ["id", "labels", "due", "subs", "sla", "owner"],
};

const STORE = "tasks.display";

function stored(): DisplayValue {
  try {
    return { ...DISPLAY, ...(JSON.parse(localStorage.getItem(STORE) ?? "{}") as object) };
  } catch {
    return DISPLAY;
  }
}

export interface Shape {
  display: DisplayValue;
  setDisplay: (display: DisplayValue) => void;
  filters: FilterValues;
  setFilters: (filters: FilterValues) => void;
}

/** How the person shapes a page. This browser remembers the display, a saved view brings its own. */
export function useShape(own?: Partial<DisplayValue>): Shape {
  const [display, setDisplay] = useState(() => ({ ...stored(), ...own }));
  const [filters, setFilters] = useState<FilterValues>({});
  return {
    display,
    setDisplay: (next) => {
      setDisplay(next);
      if (!own) localStorage.setItem(STORE, JSON.stringify(next));
    },
    filters,
    setFilters,
  };
}

/** What issues can be filtered on, with the values that exist. */
function useFields(teamIds: readonly string[]): FilterField[] {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const statuses = new Map(
    catalog.statuses
      .filter((s) => teamIds.includes(s.teamId) && !["triage", "duplicate"].includes(s.family))
      .map((s) => [s.name, s.family]),
  );
  const fields: FilterField[] = [
    {
      id: "statusNames",
      label: "Status",
      icon: ZapIcon,
      options: [...statuses].map(([name, family]) => ({
        value: name,
        label: name,
        glyph: <StatusGlyph status={glyphOf(family, name)} size={12} />,
      })),
    },
    {
      id: "priorities",
      label: "Priority",
      icon: Flag01Icon,
      options: [1, 2, 3, 4, 0].map((p) => ({
        value: String(p),
        label: PRIORITIES[p]!,
        glyph: <PriorityGlyph level={level(p)} size={12} />,
      })),
    },
    {
      id: "assigneeIds",
      label: "Assignee",
      icon: UserCircleIcon,
      options: [
        { value: NONE, label: "Nobody", glyph: <Who id={null} size={16} /> },
        ...people.list.map((p) => ({
          value: p.id,
          label: p.name,
          glyph: <Who id={p.id} size={16} />,
        })),
      ],
    },
    {
      id: "labelIds",
      label: "Label",
      icon: Tag01Icon,
      options: catalog.labels
        .filter((l) => l.teamId === null || teamIds.includes(l.teamId))
        .map((l) => ({
          value: l.id,
          label: l.name,
          glyph: <i className="tk-swatch" style={{ "--c": l.color } as CSSProperties} />,
        })),
    },
    {
      id: "projectIds",
      label: "Project",
      icon: BoxIcon,
      options: catalog.projects
        .filter((p) => p.teamIds.some((t) => teamIds.includes(t)))
        .map((p) => ({ value: p.id, label: p.name })),
    },
  ];
  return fields.filter((field) => field.options.length > 0);
}

/** Filter and Display, for the bar of the page. */
export function ShapeTools(props: {
  shape: Shape;
  teamIds: readonly string[];
  /** The page parts its issues itself: neither a board, nor a grouping, nor an order. */
  sections?: boolean;
}) {
  const { shape } = props;
  return (
    <>
      <FilterButton
        fields={useFields(props.teamIds)}
        value={shape.filters}
        onChange={shape.setFilters}
      />
      <DisplayButton
        value={shape.display}
        onChange={shape.setDisplay}
        marks={MARKS}
        {...(props.sections ? {} : { board: true, groups: GROUPINGS, orders: ORDERINGS })}
      />
    </>
  );
}

/** The issue open beside the page, and how to open another. */
function useBeside() {
  const { pathname, search } = useLocation();
  const open = search.get("i");
  const to = (key: string | null) => {
    const next = new URLSearchParams(search);
    if (key) next.set("i", key);
    else next.delete("i");
    const query = next.toString();
    // From one issue to the next, "back" still returns to the list alone.
    navigate(query ? `${pathname}?${query}` : pathname, { replace: open !== null });
  };
  return { open, onOpen: (key: string) => to(key), close: () => to(null) };
}

/** Which of the page's parts is shown: `?show=` in the address. */
export function useShow<T extends string>(all: readonly [T, ...T[]]): [T, (show: T) => void] {
  const { pathname, search } = useLocation();
  const show = all.find((s) => s === search.get("show")) ?? all[0];
  return [
    show,
    (next) => navigate(next === all[0] ? pathname : `${pathname}?show=${next}`, { replace: true }),
  ];
}

export type Conditions = InputOf<typeof listIssues>;

/** Names the issues on screen as a view, for oneself or for the team. */
function SaveView(props: {
  shape: Shape;
  conditions: Conditions;
  teamId: string | null;
  onClose: () => void;
}) {
  const catalog = useContext(CatalogContext);
  const save = useAction<typeof saveView>("views.save");
  const [name, setName] = useState("");
  const [shared, setShared] = useState(true);
  const { display, filters } = props.shape;
  const team = catalog.teams.find((t) => t.id === props.teamId);
  const send = async () => {
    if (!name.trim() || save.pending) return;
    const chosen = toFilter(filters);
    const statusIds = catalog.statuses
      .filter((s) => chosen.statusNames.includes(s.name) && (!team || s.teamId === team.id))
      .map((s) => s.id);
    const { teamId: _team, orderBy: _order, limit: _limit, ...conditions } = props.conditions;
    const view = await save
      .run({
        name: name.trim(),
        shared,
        teamId: props.teamId,
        filter: {
          ...conditions,
          ...(props.teamId ? { teamIds: [props.teamId] } : {}),
          ...(statusIds.length ? { statusIds } : {}),
          ...(chosen.assigneeIds.length ? { assigneeIds: [...chosen.assigneeIds] } : {}),
          ...(chosen.priorities.length ? { priorities: [...chosen.priorities] } : {}),
          ...(chosen.labelIds.length ? { labelIds: [...chosen.labelIds] } : {}),
          ...(chosen.projectIds.length ? { projectIds: [...chosen.projectIds] } : {}),
        },
        display: {
          layout: display.layout,
          groupBy: display.group as Grouping,
          orderBy: display.order as Ordering,
          showCompleted: display.closed ? "all" : "none",
          properties: display.marks.flatMap((m) =>
            m === "owner"
              ? ["assignee" as const]
              : m === "id" || m === "labels" || m === "due" || m === "project"
                ? [m]
                : [],
          ),
        },
      })
      .catch(() => null); // Said in the window.
    if (view) navigate(`/views/${view.id}`);
  };
  return (
    <Dialog
      title="Save as view"
      onClose={props.onClose}
      footer={
        <Button
          variant="primary"
          disabled={save.pending || !name.trim()}
          onClick={() => void send()}
        >
          Save
        </Button>
      }
    >
      <div className="tk-form">
        <Input
          data-autofocus
          aria-label="Name"
          placeholder="Name of the view"
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void send();
          }}
        />
        <Switch
          label={team ? `Shared with ${team.name}` : "Shared with everyone"}
          checked={shared}
          onChange={(event) => setShared(event.currentTarget.checked)}
        />
        {save.error ? <p className="fg-ws-error">{save.error.message}</p> : null}
      </div>
    </Dialog>
  );
}

/** The body of a page of issues, under its bar. */
export function Listed(props: {
  /** Undefined while they are read. */
  issues: readonly Item[] | undefined;
  shape: Shape;
  teamIds: readonly string[];
  /** What the page asked for: a view saved from it asks the same. */
  conditions: Conditions;
  /** The team a view saved from here belongs to; null for everyone. */
  teamId: string | null;
  empty: ReactNode;
  /** Above the list. */
  top?: ReactNode;
  subs?: SubCounts | undefined;
  /** Parts the page makes itself, from the issues left by the filters. */
  sections?: (issues: Item[]) => { label: string; issues: Item[] }[];
}) {
  const { shape } = props;
  const catalog = useContext(CatalogContext);
  const tools = useTools();
  const beside = useBeside();
  const fields = useFields(props.teamIds);
  const [saving, setSaving] = useState(false);
  const { display } = shape;

  const all = props.issues ? tools.shown(props.issues) : [];
  const left = narrow(all, toFilter(shape.filters), catalog.statuses).filter(
    (i) => display.closed || !isClosed(i.family),
  );
  const sections = props.sections?.(left);
  const count = sections ? sections.reduce((n, s) => n + s.issues.length, 0) : left.length;
  const ordering = display.order as Ordering;
  const filtered = Object.keys(shape.filters).length > 0;
  const seed = all.find((i) => i.key === beside.open);

  return (
    <>
      <div className="fg-ap-fill fg-ap-main">
        {props.top}
        <FilterLine
          fields={fields}
          value={shape.filters}
          onChange={shape.setFilters}
          onSave={() => setSaving(true)}
        />
        {!props.issues || !catalog.ready ? null : count === 0 ? (
          filtered ? (
            <EmptyView
              scene="search"
              title="Nothing matches"
              text="No issue has all of these filters."
              action={<Button onClick={() => shape.setFilters({})}>Clear the filters</Button>}
            />
          ) : (
            props.empty
          )
        ) : display.layout === "board" && !sections ? (
          <IssueBoard
            issues={left}
            teamIds={props.teamIds}
            ordering={ordering}
            open={beside.open}
            onOpen={beside.onOpen}
          />
        ) : (
          <IssueList
            issues={arrange(left, ordering)}
            grouping={display.group as Grouping}
            show={display.marks}
            open={beside.open}
            onOpen={beside.onOpen}
            subs={props.subs}
            sections={sections}
          />
        )}
        {props.issues && props.issues.length >= MOST ? (
          <p className="tk-more">The first {MOST} issues are here. Filter to find the others.</p>
        ) : null}
      </div>
      {beside.open ? (
        <Side issueKey={beside.open} seed={seed} onOpen={beside.onOpen} onClose={beside.close} />
      ) : null}
      {saving ? (
        <SaveView
          shape={shape}
          conditions={props.conditions}
          teamId={props.teamId}
          onClose={() => setSaving(false)}
        />
      ) : null}
    </>
  );
}
