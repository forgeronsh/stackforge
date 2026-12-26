// The window that files an issue, from any page: the C key, "New issue", or the "+" of a group,
// which fills in what the group says.
import { Button } from "@stackforge/ui/button";
import { Switch } from "@stackforge/ui/controls";
import { Dialog } from "@stackforge/ui/dialog";
import { SelectMenu } from "@stackforge/ui/overlays";
import { navigate, useAction, useLauncher } from "@stackforge/sdk/pages";
import { useContext, useRef, useState } from "react";

import type { createIssue } from "../../modules/issues/actions/create-issue.action.ts";
import type { listIssues } from "../../modules/issues/queries/list-issues.query.ts";
import { CatalogContext, statusesOf } from "./catalog.ts";
import { Fields, chip } from "./fields.tsx";
import { twinOf } from "./model.ts";
import { Lead } from "./patterns.tsx";
import { useRead } from "./read.ts";
import { useTools, type Draft, type Fielded, type IssueChange } from "./use-tools.ts";

const BLANK = {
  priority: 0,
  assigneeId: null,
  dueDate: null,
  labelIds: [],
  projectId: null,
  milestoneId: null,
  cycleId: null,
  estimate: null,
} as const;

const TEAM = "tasks.team";

export function NewIssue(props: { start: Partial<Draft>; onClose: () => void }) {
  const catalog = useContext(CatalogContext);
  const me = useLauncher()?.person.id ?? "";
  const tools = useTools();
  const create = useAction<typeof createIssue>("issues.create");
  const { statusName, title: firstTitle, description: firstText, ...start } = props.start;
  const [fields, setFields] = useState<Partial<Fielded>>(start);
  const [title, setTitle] = useState(firstTitle ?? "");
  const [description, setDescription] = useState(firstText ?? "");
  const [again, setAgain] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const last = localStorage.getItem(TEAM);
  const team =
    catalog.teams.find((t) => t.id === fields.teamId) ??
    catalog.teams.find((t) => t.id === last && t.memberIds.includes(me)) ??
    catalog.teams.find((t) => t.memberIds.includes(me)) ??
    catalog.teams[0];
  const statuses = statusesOf(catalog, team?.id ?? "");
  const status =
    statuses.find((s) => s.id === fields.statusId) ??
    statuses.find((s) => s.name === statusName) ??
    statuses.find((s) => s.id === team?.defaultStatusId) ??
    statuses[0];
  const issue: Fielded = {
    ...BLANK,
    ...fields,
    teamId: team?.id ?? "",
    statusId: status?.id ?? "",
    family: status?.family ?? "",
  };
  const others = useRead<typeof listIssues>("issues.list", { teamId: issue.teamId, limit: 500 });
  const twin = twinOf(title, others.data ?? []);

  /** Another team has its own statuses, labels, projects, cycles and points. */
  const toTeam = (teamId: string) =>
    setFields({
      teamId,
      priority: issue.priority,
      assigneeId: issue.assigneeId,
      dueDate: issue.dueDate,
    });

  const send = async () => {
    if (!team || !title.trim() || create.pending) return;
    const { family: _family, ...given } = issue;
    const filed = await create
      .run({ ...given, labelIds: [...given.labelIds], title: title.trim(), description })
      .catch(() => null); // Said in the window.
    if (!filed) return;
    localStorage.setItem(TEAM, team.id);
    tools.say(`${filed.key} created`, () => navigate(`/issues/${filed.key}`), "Open");
    if (!again) return props.onClose();
    setTitle("");
    setDescription("");
    field.current?.focus();
  };

  if (catalog.ready && !team)
    return (
      <Dialog title="New issue" onClose={props.onClose} className="tk-new">
        <p>There is no team yet. An admin of Tasks creates the first one.</p>
      </Dialog>
    );
  return (
    <Dialog
      title="New issue"
      className="tk-new"
      onClose={props.onClose}
      footer={
        <>
          <Switch
            label="Create more"
            checked={again}
            onChange={(event) => setAgain(event.currentTarget.checked)}
          />
          <Button
            variant="primary"
            disabled={create.pending || !title.trim()}
            onClick={() => void send()}
          >
            Create
          </Button>
        </>
      }
    >
      <div
        className="tk-form"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
        }}
      >
        <input
          ref={field}
          data-autofocus
          className="tk-new-t"
          aria-label="Title"
          placeholder="What has to be done?"
          maxLength={255}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            if (!event.nativeEvent.isComposing) void send();
          }}
        />
        <textarea
          className="tk-new-d"
          aria-label="Description"
          rows={3}
          placeholder="Add details"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        {twin ? (
          <Lead
            action={
              <Button
                size="sm"
                onClick={() => {
                  props.onClose();
                  navigate(`/issues/${twin.key}`);
                }}
              >
                Look
              </Button>
            }
          >
            Already there? {twin.key}, {twin.title}
          </Lead>
        ) : null}
        <div className="fg-ap-chips">
          {catalog.teams.length > 1 ? (
            <SelectMenu
              label="Team"
              variant="chip"
              options={catalog.teams.map((t) => ({ value: t.id, label: t.name }))}
              value={issue.teamId}
              onChange={(teamId) => teamId && toTeam(teamId)}
            />
          ) : null}
          <Fields
            issue={issue}
            set={(change: IssueChange) => setFields({ ...fields, ...change })}
            wrap={chip}
          />
        </div>
        {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
      </div>
    </Dialog>
  );
}
