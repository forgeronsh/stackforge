// A list of issues a person can shape: tabs, filters, grouping, ordering, list or board, a
// selection that changes many at once, and saving all of it as a view.
import { Cancel01Icon, CustomizeIcon, FilterIcon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Segmented, Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Input } from "@stackforge/ui/form";
import { Icon } from "@stackforge/ui/icon";
import { OptionPicker } from "@stackforge/ui/pickers";
import { Popover } from "@stackforge/ui/popover";
import { Pills } from "@stackforge/ui/trame-marks";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { useContext, useState, type ReactNode } from "react";

import type { archiveIssue } from "../../modules/issues/actions/archive-issue.action.ts";
import type { bulkUpdateIssues } from "../../modules/issues/actions/bulk-update-issues.action.ts";
import type { updateIssue } from "../../modules/issues/actions/update-issue.action.ts";
import type { saveView } from "../../modules/views/index.ts";
import { CatalogContext } from "./catalog.ts";
import { IssueBoard, IssueList } from "./issues.tsx";
import {
  arrange,
  filterCount,
  narrow,
  NO_FILTER,
  NONE,
  PRIORITIES,
  type Filter,
  type Grouping,
  type IssueLike,
  type Ordering,
  type Tab,
} from "./model.ts";
import { PeopleContext } from "./people.tsx";

export interface Display {
  layout: "list" | "board";
  grouping: Grouping;
  ordering: Ordering;
  completed: boolean;
  subIssues: boolean;
}

const DISPLAY: Display = {
  layout: "list",
  grouping: "status",
  ordering: "priority",
  completed: true,
  subIssues: true,
};

const KEY = "tasks.display";

function stored(): Display {
  try {
    return { ...DISPLAY, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Display>) };
  } catch {
    return DISPLAY;
  }
}

type Field = keyof Filter;

/** The values each field of the filter offers, with their names. */
function useFilterFields(): { field: Field; label: string; options: [string, string][] }[] {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  return [
    {
      field: "statusNames",
      label: "Status",
      options: [...new Set(catalog.statuses.map((s) => s.name))].map((n) => [n, n]),
    },
    {
      field: "assigneeIds",
      label: "Assignee",
      options: [[NONE, "No assignee"], ...people.list.map((p): [string, string] => [p.id, p.name])],
    },
    {
      field: "priorities",
      label: "Priority",
      options: PRIORITIES.map((name, i) => [String(i), name]),
    },
    { field: "labelIds", label: "Labels", options: catalog.labels.map((l) => [l.id, l.name]) },
    {
      field: "projectIds",
      label: "Project",
      options: [
        [NONE, "No project"],
        ...catalog.projects.map((p): [string, string] => [p.id, p.name]),
      ],
    },
  ];
}

function toggle(filter: Filter, field: Field, value: string): Filter {
  const current = (filter[field] as readonly (string | number)[]).map(String);
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  return { ...filter, [field]: field === "priorities" ? next.map(Number) : next };
}

function SaveView(props: {
  filter: Filter;
  display: Display;
  teamId: string | null;
  onClose: () => void;
}) {
  const save = useAction<typeof saveView>("views.save");
  const catalog = useContext(CatalogContext);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(true);
  const submit = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!name.trim()) return;
    const { filter, display } = props;
    const statusIds = catalog.statuses
      .filter((s) => filter.statusNames.includes(s.name))
      .map((s) => s.id);
    const view = await save
      .run({
        name,
        shared,
        teamId: props.teamId,
        filter: {
          ...(props.teamId ? { teamIds: [props.teamId] } : {}),
          ...(filter.assigneeIds.length ? { assigneeIds: [...filter.assigneeIds] } : {}),
          ...(filter.priorities.length ? { priorities: [...filter.priorities] } : {}),
          ...(filter.labelIds.length ? { labelIds: [...filter.labelIds] } : {}),
          ...(filter.projectIds.length ? { projectIds: [...filter.projectIds] } : {}),
          ...(statusIds.length ? { statusIds } : {}),
        },
        display: {
          layout: display.layout,
          groupBy: display.grouping,
          orderBy: display.ordering,
          showCompleted: display.completed ? "all" : "none",
          showSubIssues: display.subIssues,
        },
      })
      .catch(() => null);
    if (view) navigate(`/views?view=${view.id}`);
  };
  return (
    <Dialog title="Save as view" onClose={props.onClose}>
      <form className="tk-form" onSubmit={submit}>
        <Input
          autoFocus
          aria-label="Name"
          placeholder="Name of the view"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Switch
          label="Everyone who can see these issues gets the view"
          checked={shared}
          onChange={(event) => setShared(event.currentTarget.checked)}
        />
        {save.error ? <p className="fg-ws-error">{save.error.message}</p> : null}
        <div className="tk-form-end">
          <Button type="submit" variant="primary" disabled={save.pending || !name.trim()}>
            Save view
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Explorer(props: {
  issues: readonly IssueLike[];
  /** The tabs All, Active and Backlog. */
  tabs?: boolean;
  /** Set on a saved view: how it asks to be shown, not what this browser last chose. */
  display?: Partial<Display>;
  /** The team a saved view belongs to; null for the whole app. */
  teamId?: string | null;
  /** More controls at the right of the bar. */
  tools?: ReactNode;
  empty?: ReactNode;
  /** Hides "Save as view", on a page that already is one. */
  saved?: boolean;
}) {
  const catalog = useContext(CatalogContext);
  const [tab, setTab] = useState<Tab>("all");
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [display, setDisplayState] = useState<Display>(() => ({ ...stored(), ...props.display }));
  const [saving, setSaving] = useState(false);
  const update = useAction<typeof updateIssue>("issues.update");
  const bulk = useAction<typeof bulkUpdateIssues>("issues.bulkUpdate");
  const archive = useAction<typeof archiveIssue>("issues.archive");
  const fields = useFilterFields();

  const setDisplay = (change: Partial<Display>) => {
    const next = { ...display, ...change };
    setDisplayState(next);
    if (!props.display) localStorage.setItem(KEY, JSON.stringify(next));
  };
  const shown = arrange(
    narrow(props.issues, {
      tab,
      filter,
      completed: display.completed,
      subIssues: display.subIssues,
      statuses: catalog.statuses,
    }),
    display.ordering,
  );
  const chosen = fields.flatMap(({ field, label, options }) =>
    (filter[field] as readonly (string | number)[]).map((value) => ({
      field,
      label,
      value: String(value),
      name: options.find(([v]) => v === String(value))?.[1] ?? String(value),
    })),
  );
  const failure = update.error ?? bulk.error ?? archive.error;

  return (
    <>
      <div className="fg-tb fg-tb-sub tk-fbar">
        {props.tabs ? (
          <Pills
            label="Issues shown"
            value={tab}
            onChange={setTab}
            options={[
              { value: "all", label: "All" },
              { value: "active", label: "Active" },
              { value: "backlog", label: "Backlog" },
            ]}
          />
        ) : null}
        <span className="fg-tb-end">
          {props.tools}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" />}>
              <Icon icon={FilterIcon} size={12} variant="mono" />
              Filter
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {fields.map(({ field, label, options }) =>
                options.length > 0 ? (
                  <DropdownMenuSub key={field}>
                    <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {options.map(([value, name]) => (
                        <DropdownMenuCheckboxItem
                          key={value}
                          checked={(filter[field] as readonly (string | number)[])
                            .map(String)
                            .includes(value)}
                          onCheckedChange={() => setFilter(toggle(filter, field, value))}
                        >
                          {name}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ) : null,
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover
            label="Display options"
            align="end"
            width={280}
            trigger={
              <Button size="sm">
                <Icon icon={CustomizeIcon} size={12} variant="mono" />
                Display
              </Button>
            }
          >
            <div className="tk-form">
              <Segmented
                label="Layout"
                block
                value={display.layout}
                onChange={(layout) => setDisplay({ layout: layout as Display["layout"] })}
                options={[
                  { value: "list", label: "List" },
                  { value: "board", label: "Board" },
                ]}
              />
              <div className="tk-form-row">
                <span>Grouping</span>
                <OptionPicker<Grouping>
                  label="Grouping"
                  value={display.grouping}
                  onChange={(grouping) => setDisplay({ grouping })}
                  options={[
                    { value: "status", label: "Status" },
                    { value: "assignee", label: "Assignee" },
                    { value: "project", label: "Project" },
                    { value: "priority", label: "Priority" },
                    { value: "none", label: "No grouping" },
                  ]}
                />
              </div>
              <div className="tk-form-row">
                <span>Ordering</span>
                <OptionPicker<Ordering>
                  label="Ordering"
                  value={display.ordering}
                  onChange={(ordering) => setDisplay({ ordering })}
                  options={[
                    { value: "priority", label: "Priority" },
                    { value: "due", label: "Due date" },
                    { value: "title", label: "Title" },
                    { value: "manual", label: "Manual" },
                  ]}
                />
              </div>
              <Switch
                label="Show completed issues"
                checked={display.completed}
                onChange={(event) => setDisplay({ completed: event.currentTarget.checked })}
              />
              <Switch
                label="Show sub-issues"
                checked={display.subIssues}
                onChange={(event) => setDisplay({ subIssues: event.currentTarget.checked })}
              />
            </div>
          </Popover>
        </span>
      </div>
      {filterCount(filter) > 0 ? (
        <div className="tk-chips">
          {chosen.map((c) => (
            <Button
              key={`${c.field}:${c.value}`}
              size="sm"
              aria-label={`Remove the filter ${c.label} ${c.name}`}
              onClick={() => setFilter(toggle(filter, c.field, c.value))}
            >
              <span className="fg-faint">{c.label}</span>
              {c.name}
              <Icon icon={Cancel01Icon} size={12} variant="mono" />
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setFilter(NO_FILTER)}>
            Clear
          </Button>
          {props.saved ? null : (
            <Button size="sm" variant="ghost" onClick={() => setSaving(true)}>
              Save as view
            </Button>
          )}
        </div>
      ) : null}
      {failure ? <p className="fg-ws-error">{failure.message}</p> : null}
      {shown.length === 0 ? (
        props.issues.length === 0 ? (
          props.empty
        ) : (
          <p className="tk-none fg-muted">No issue matches. Change the tab or the filters.</p>
        )
      ) : display.layout === "board" ? (
        <IssueBoard
          issues={shown}
          onMove={(issue, statusId) =>
            void update.run({ issue: issue.id, statusId }).catch(() => {})
          }
        />
      ) : (
        <div className="fg-list">
          <IssueList
            issues={shown}
            grouping={display.grouping}
            selection={{
              busy: bulk.pending || archive.pending,
              change: (ids, change) => bulk.run({ issues: ids, ...change }),
              archive: (ids) => Promise.all(ids.map((issue) => archive.run({ issue }))),
            }}
          />
        </div>
      )}
      {saving ? (
        <SaveView
          filter={filter}
          display={display}
          teamId={props.teamId ?? null}
          onClose={() => setSaving(false)}
        />
      ) : null}
    </>
  );
}
