// How issues show in a list: one line each, grouped, with the keyboard, a menu under the right
// button, and a bar for what is ticked. Its marks are pickers: a click changes the issue there.
import {
  ArchiveIcon,
  BoxIcon,
  Calendar01Icon,
  Cancel01Icon,
  Flag01Icon,
  LinkIcon,
  PlusIcon,
  Timer01Icon,
  UserCircleIcon,
  ZapIcon,
} from "@forgeron/icons";
import type { ActionMenuEntry } from "@stackforge/ui/action-menu";
import { Badge } from "@stackforge/ui/badge";
import { ListGroup, ListRow, RowPick } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { ContextMenu } from "@stackforge/ui/context-menu";
import { PriorityGlyph, StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { DatePicker } from "@stackforge/ui/overlays";
import { OptionPicker, PersonPicker, PriorityPicker } from "@stackforge/ui/pickers";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import { navigate, useLauncher } from "@stackforge/sdk/pages";
import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { CatalogContext, statusesOf } from "./catalog.ts";
import { pickable } from "./fields.tsx";
import {
  glyphOf,
  group,
  isClosed,
  nearDay,
  NONE,
  PRIORITIES,
  timeLeft,
  today,
  type Grouping,
  type IssueLike,
  type SlaLike,
} from "./model.ts";
import { PeopleContext, Who } from "./people.tsx";
import { busy, useTools, type BulkChange, type Draft } from "./use-tools.ts";

/** An issue as a list shows it. */
export type Listed = IssueLike & { sla?: SlaLike | null };

/** Done and total sub-issues, by the id of their parent. */
export type SubCounts = ReadonlyMap<string, { done: number; total: number }>;

export const level = (priority: number) => priority as PriorityLevel;

/** A due date: late and today are said in colour, a date further away stays quiet. */
export function Due(props: { date: string | null; closed?: boolean }) {
  if (!props.date) return null;
  const now = today();
  const tone =
    props.closed || props.date > now ? "" : props.date < now ? "fg-ap-late" : "fg-ap-soon";
  return (
    <Badge variant="plain" icon={Calendar01Icon} className={tone}>
      {nearDay(props.date)}
    </Badge>
  );
}

/** The time left to solve an issue, for the teams that count it. */
export function TimeLeft(props: { sla: SlaLike | null | undefined; long?: boolean }) {
  const left = timeLeft(props.sla ?? null);
  if (!left) return null;
  return (
    <Badge
      variant="plain"
      icon={Timer01Icon}
      className={left.late ? "fg-ap-late" : left.soon ? "fg-ap-soon" : ""}
    >
      {left.text}
      {props.long && !left.late ? " to solve it" : ""}
    </Badge>
  );
}

/** A label: its name after a dot of its colour. */
export function Label(props: { id: string; className?: string }) {
  const label = useContext(CatalogContext).labels.find((l) => l.id === props.id);
  if (!label) return null;
  return (
    <Badge variant="plain" className={`tk-label ${props.className ?? ""}`}>
      <i className="tk-swatch" style={{ "--c": label.color } as CSSProperties} />
      {label.name}
    </Badge>
  );
}

type Field = "status" | "priority" | "assignee";

/** One issue on one line. The line opens it; its marks change it. */
export function Row(props: {
  issue: Listed;
  /** The facts shown, by the ids of the display options. */
  show: readonly string[];
  onOpen: () => void;
  subs?: SubCounts | undefined;
  current?: boolean;
  open?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  /** The picker the keyboard opened, if any. */
  pick?: Field | null;
  onPick?: (field: Field | null) => void;
  /** What ends the line, after its facts. */
  end?: ReactNode;
}) {
  const { issue, onPick, pick } = props;
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id;
  const { set } = useTools();
  const has = (fact: string) => props.show.includes(fact);
  const status = catalog.statuses.find((s) => s.id === issue.statusId);
  const project = catalog.projects.find((p) => p.id === issue.projectId);
  const subs = props.subs?.get(issue.id);
  const held = (field: Field) =>
    onPick
      ? { open: pick === field, onOpenChange: (on: boolean) => onPick(on ? field : null) }
      : {};
  return (
    <ListRow
      id={issue.key}
      title={issue.title}
      href={`/issues/${issue.key}`}
      onOpen={props.onOpen}
      current={props.current ?? false}
      open={props.open ?? false}
      selected={props.selected ?? false}
      {...(props.onSelect ? { onSelect: props.onSelect } : {})}
      start={
        <>
          <RowPick title={PRIORITIES[issue.priority] ?? ""}>
            <PriorityPicker
              value={level(issue.priority)}
              onChange={(priority) => set(issue, { priority })}
              {...held("priority")}
            >
              <PriorityGlyph level={level(issue.priority)} size={12} />
            </PriorityPicker>
          </RowPick>
          {has("id") ? <span className="fg-ap-id">{issue.key}</span> : null}
          <RowPick title={status?.name ?? ""}>
            <OptionPicker
              label="Status"
              numbered
              value={issue.statusId}
              onChange={(statusId) => set(issue, { statusId })}
              options={statusesOf(catalog, issue.teamId, issue.statusId).map((s) => ({
                value: s.id,
                label: s.name,
                glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
              }))}
              {...held("status")}
            >
              <StatusGlyph status={glyphOf(issue.family, status?.name)} size={12} />
            </OptionPicker>
          </RowPick>
        </>
      }
    >
      {has("subs") && subs ? (
        <span className="fg-mline fg-ap-not-phone">
          <ProgressRing value={subs.done} max={subs.total} size="sm" />
          {subs.done}/{subs.total}
        </span>
      ) : null}
      {has("sla") ? <TimeLeft sla={issue.sla} /> : null}
      {has("labels")
        ? issue.labelIds
            .slice(0, 2)
            .map((id) => <Label key={id} id={id} className="fg-ap-not-phone" />)
        : null}
      {has("project") && project ? (
        <Badge variant="plain" icon={BoxIcon} className="fg-ap-not-phone">
          {project.name}
        </Badge>
      ) : null}
      {has("due") ? <Due date={issue.dueDate} closed={isClosed(issue.family)} /> : null}
      {has("owner") ? (
        <RowPick title={people.name(issue.assigneeId)}>
          <PersonPicker
            people={pickable(people)}
            {...(me ? { me } : {})}
            noneLabel="Nobody"
            value={issue.assigneeId}
            onChange={(assigneeId) => set(issue, { assigneeId })}
            {...held("assignee")}
          >
            <Who id={issue.assigneeId} size={20} />
          </PersonPicker>
        </RowPick>
      ) : null}
      {props.end}
    </ListRow>
  );
}

const FAMILIES = [
  { value: "backlog", label: "Backlog" },
  { value: "unstarted", label: "Todo" },
  { value: "started", label: "In progress" },
  { value: "completed", label: "Done" },
  { value: "canceled", label: "Canceled" },
] as const;

const mark = (icon: typeof ZapIcon, text: string) => (
  <>
    <Icon icon={icon} size={12} variant="mono" />
    {text}
  </>
);

/** What can be done at once to the issues that are ticked. */
function SelectionBar(props: { issues: readonly Listed[]; onClear: () => void }) {
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id;
  const tools = useTools();
  const all = (change: BulkChange, done: string) => {
    tools.setMany(props.issues, change, done);
    props.onClear();
  };
  return (
    <div className="fg-selbar" role="toolbar" aria-label="Selected issues">
      <span className="fg-selbar-n">{props.issues.length} selected</span>
      <span className="fg-vr" />
      <span className="fg-ap-chips tk-bulk">
        <OptionPicker<(typeof FAMILIES)[number]["value"]>
          label="Status"
          numbered
          onChange={(family) =>
            all({ family }, `moved to ${FAMILIES.find((f) => f.value === family)?.label}`)
          }
          options={FAMILIES.map((f) => ({
            ...f,
            glyph: <StatusGlyph status={glyphOf(f.value)} size={12} />,
          }))}
        >
          {mark(ZapIcon, "Status")}
        </OptionPicker>
        <PriorityPicker
          onChange={(priority) => all({ priority }, `set to ${PRIORITIES[priority]}`)}
        >
          {mark(Flag01Icon, "Priority")}
        </PriorityPicker>
        <PersonPicker
          people={pickable(people)}
          {...(me ? { me } : {})}
          noneLabel="Nobody"
          onChange={(assigneeId) =>
            all({ assigneeId }, `given to ${assigneeId ? people.name(assigneeId) : "nobody"}`)
          }
        >
          {mark(UserCircleIcon, "Assignee")}
        </PersonPicker>
        <DatePicker
          label="Due date"
          onChange={(dueDate) =>
            all({ dueDate }, dueDate ? `due ${nearDay(dueDate)}` : "without a date")
          }
        >
          {mark(Calendar01Icon, "Due date")}
        </DatePicker>
      </span>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          tools.archive(props.issues);
          props.onClear();
        }}
      >
        {mark(ArchiveIcon, "Archive")}
      </Button>
      <IconButton
        icon={Cancel01Icon}
        label="Clear the selection"
        size="sm"
        onClick={props.onClear}
      />
    </div>
  );
}

/** The same actions under the right button of a row or a long press. */
function useRowMenu() {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const tools = useTools();
  const items = (issue: Listed): ActionMenuEntry[] => [
    { id: "open", label: "Open the page", icon: LinkIcon },
    {
      id: "status",
      label: "Status",
      icon: ZapIcon,
      items: statusesOf(catalog, issue.teamId).map((s) => ({
        id: `status:${s.id}`,
        label: s.name,
        glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
        checked: issue.statusId === s.id,
      })),
    },
    {
      id: "priority",
      label: "Priority",
      icon: Flag01Icon,
      items: [1, 2, 3, 4, 0].map((p) => ({
        id: `priority:${p}`,
        label: PRIORITIES[p]!,
        glyph: <PriorityGlyph level={level(p)} size={12} />,
        checked: issue.priority === p,
      })),
    },
    {
      id: "assignee",
      label: "Assignee",
      icon: UserCircleIcon,
      items: [{ id: null, name: "Nobody" }, ...people.list].map((p) => ({
        id: `assignee:${p.id ?? ""}`,
        label: p.name,
        glyph: <Who id={p.id} size={16} />,
        checked: issue.assigneeId === p.id,
      })),
    },
    { separator: true },
    { id: "archive", label: "Archive", icon: ArchiveIcon },
  ];
  const run = (issue: Listed, id: string) => {
    const at = id.indexOf(":");
    const value = id.slice(at + 1);
    if (id === "open") navigate(`/issues/${issue.key}`);
    else if (id === "archive") tools.archive([issue]);
    else if (id.startsWith("status:")) tools.set(issue, { statusId: value });
    else if (id.startsWith("priority:")) tools.set(issue, { priority: Number(value) });
    else tools.set(issue, { assigneeId: value || null });
  };
  return { items, run };
}

/** Beside its panel a row keeps what fits: its number, its date, its face. */
const NARROW = ["id", "due", "owner"];

/**
 * Issues in groups that fold. J and K move, Enter opens, X ticks, S P A change the line under
 * the cursor, Escape clears what is ticked.
 */
export function IssueList(props: {
  issues: readonly Listed[];
  grouping: Grouping;
  show: readonly string[];
  /** The key of the issue in the side panel. */
  open: string | null;
  onOpen: (key: string) => void;
  subs?: SubCounts | undefined;
  /** Parts the page made itself, in place of the grouping. */
  sections?: readonly { label: string; issues: Listed[] }[] | undefined;
}) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const tools = useTools();
  const menu = useRowMenu();
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [pick, setPick] = useState<{ id: string; field: Field } | null>(null);
  const flip = (list: readonly string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  const parts: { key: string; label: string; family?: string; issues: Listed[] }[] =
    props.sections?.map((s) => ({ key: s.label, ...s })) ??
    group(props.issues, props.grouping, {
      statuses: catalog.statuses,
      person: people.name,
      projects: catalog.projects,
    });
  const flat = parts.filter((p) => !folded.includes(p.key)).flatMap((p) => p.issues);
  // Only what is still on screen is ticked: a filter or another page drops the rest.
  const chosen = flat.filter((i) => ticked.includes(i.id));
  const openId = flat.find((i) => i.key === props.open)?.id ?? null;

  const live = useRef({ flat, cursor, openId, ticked, onOpen: props.onOpen });
  live.current = { flat, cursor, openId, ticked, onOpen: props.onOpen };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (busy(event)) return;
      const { flat, cursor, openId, ticked, onOpen } = live.current;
      const at = openId ?? cursor;
      const key = event.key.toLowerCase();
      const step =
        key === "j" || key === "arrowdown" ? 1 : key === "k" || key === "arrowup" ? -1 : 0;
      const fields: Record<string, Field> = { s: "status", p: "priority", a: "assignee" };
      if (step !== 0) {
        const index = flat.findIndex((i) => i.id === at) + step;
        const next = flat[Math.max(0, Math.min(flat.length - 1, index))];
        if (!next) return;
        event.preventDefault();
        // The keys now lead: a button left with the focus must not take the next Enter.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        setCursor(next.id);
        if (openId) onOpen(next.key);
        document
          .querySelector(`[data-id="${CSS.escape(next.key)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      } else if (key === "x" && at) setTicked(flip(ticked, at));
      else if (key === "escape" && ticked.length > 0) {
        event.stopImmediatePropagation();
        setTicked([]);
      } else if (at && !openId && fields[key]) {
        event.preventDefault();
        setPick({ id: at, field: fields[key] });
      } else if (key === "enter" && cursor && !openId) {
        // A row or a button that has the focus answers Enter itself.
        if ((event.target as HTMLElement).closest("button, a, [role=button]")) return;
        const found = flat.find((i) => i.id === cursor);
        if (found) onOpen(found.key);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /** What a new issue takes from the group whose "+" files it. */
  const startOf = (part: (typeof parts)[number]): Partial<Draft> => {
    if (props.grouping === "status") return { statusName: part.label };
    if (props.grouping === "priority") return { priority: Number(part.key) };
    const id = part.key === NONE ? null : part.key;
    return props.grouping === "assignee" ? { assigneeId: id } : { projectId: id };
  };
  const glyph = (part: (typeof parts)[number]) => {
    if (part.family) return <StatusGlyph status={glyphOf(part.family, part.label)} size={12} />;
    if (props.sections) return null;
    if (props.grouping === "assignee")
      return <Who id={part.key === NONE ? null : part.key} size={16} />;
    if (props.grouping === "priority")
      return <PriorityGlyph level={level(Number(part.key))} size={12} />;
    return <Icon icon={BoxIcon} size={12} variant="mono" />;
  };

  const show = props.open ? props.show.filter((p) => NARROW.includes(p)) : props.show;
  return (
    <div className={chosen.length ? "fg-ap-scroll fg-ap-anysel" : "fg-ap-scroll"}>
      {parts.map((part) => {
        const rows = part.issues.map((issue) => (
          <ContextMenu
            key={issue.id}
            label={issue.key}
            items={menu.items(issue)}
            onSelect={(id) => menu.run(issue, id)}
          >
            <Row
              issue={issue}
              show={show}
              subs={props.subs}
              current={cursor === issue.id}
              open={openId === issue.id}
              selected={ticked.includes(issue.id)}
              onSelect={() => setTicked(flip(ticked, issue.id))}
              onOpen={() => {
                setCursor(issue.id);
                props.onOpen(issue.key);
              }}
              pick={pick?.id === issue.id ? pick.field : null}
              onPick={(field) => setPick(field ? { id: issue.id, field } : null)}
            />
          </ContextMenu>
        ));
        if (!props.sections && props.grouping === "none") return <div key={part.key}>{rows}</div>;
        return (
          <ListGroup
            key={part.key}
            glyph={glyph(part)}
            label={part.label}
            count={part.issues.length}
            closed={folded.includes(part.key)}
            onToggle={() => setFolded(flip(folded, part.key))}
            add={
              props.sections ? null : (
                <IconButton
                  icon={PlusIcon}
                  label={`New issue in ${part.label}`}
                  size="sm"
                  onClick={() => tools.create(startOf(part))}
                />
              )
            }
          >
            {rows}
          </ListGroup>
        );
      })}
      {chosen.length > 0 ? <SelectionBar issues={chosen} onClear={() => setTicked([])} /> : null}
    </div>
  );
}
