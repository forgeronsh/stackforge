// One issue: what it says, its steps and links, what happened to it, and on the right the
// properties a click changes. Everything is edited in place.
import { MoreHorizontalIcon, PencilIcon, PlusIcon } from "@forgeron/icons";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Input } from "@stackforge/ui/form";
import { DatePicker } from "@stackforge/ui/overlays";
import { Icon } from "@stackforge/ui/icon";
import {
  CyclePicker,
  LabelPicker,
  OptionPicker,
  PersonPicker,
  PriorityPicker,
} from "@stackforge/ui/pickers";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import { StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useLauncher, useParams, useQuery } from "@stackforge/sdk/pages";
import { useContext, useEffect, useRef, useState } from "react";

import { describe, readable, type Names } from "../../../../shared/ui/activity.ts";
import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { IssueRow } from "../../../../shared/ui/issues.tsx";
import { glyphOf, isClosed, moment } from "../../../../shared/ui/model.ts";
import { PeopleContext, Who } from "../../../../shared/ui/people.tsx";
import { Watchers } from "../../../../shared/ui/presence.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { getProject, listCycles } from "../../../planning/index.ts";
import type { archiveIssue } from "../../actions/archive-issue.action.ts";
import type { commentIssue } from "../../actions/comment-issue.action.ts";
import type { createIssue } from "../../actions/create-issue.action.ts";
import type { relateIssues } from "../../actions/relate-issues.action.ts";
import type { subscribeIssue } from "../../actions/subscribe-issue.action.ts";
import type { trashIssue } from "../../actions/trash-issue.action.ts";
import type { updateIssue } from "../../actions/update-issue.action.ts";
import { ESTIMATE_POINTS, TSHIRT } from "../../domain/value-objects/estimate.vo.ts";
import type { getIssue } from "../../queries/get-issue.query.ts";
import type { issueActivity } from "../../queries/issue-activity.query.ts";

type Found = NonNullable<ReturnType<typeof useQuery<typeof getIssue>>["data"]>;
type Activity = NonNullable<ReturnType<typeof useQuery<typeof issueActivity>>["data"]>;

const RELATIONS = {
  blocks: "Blocks",
  blockedBy: "Blocked by",
  related: "Related to",
  duplicateOf: "Duplicate of",
  duplicatedBy: "Duplicated by",
} as const;
type Linkable = "blocks" | "blockedBy" | "related";
const LINKABLE: readonly Linkable[] = ["blocks", "blockedBy", "related"];

const quiet = (work: Promise<unknown>) => void work.catch(() => {});

/** Text edited where it is read: it grows with what it holds and is saved on the way out. */
function EditText(props: {
  label: string;
  value: string;
  placeholder?: string;
  className: string;
  /** Enter saves instead of breaking the line, and an empty text is not kept. */
  single?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const text = draft ?? props.value;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={props.label}
      placeholder={props.placeholder}
      className={`tk-edit ${props.className}`}
      value={text}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (props.single || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        setDraft(null);
        if (draft === null || draft === props.value) return;
        if (props.single && !draft.trim()) return;
        props.onSave(draft);
      }}
    />
  );
}

function SubIssues(props: { found: Found }) {
  const { issue, children } = props.found;
  const create = useAction<typeof createIssue>("issues.create");
  const [title, setTitle] = useState<string | null>(null);
  const done = children.filter((c) => c.family === "completed").length;
  const add = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!title?.trim() || create.pending) return;
    quiet(
      create
        .run({ teamId: issue.teamId, title, parentId: issue.id, projectId: issue.projectId })
        .then(() => setTitle("")),
    );
  };
  return (
    <div className="fg-tk-section">
      <div className="fg-tk-section-h">
        <span className="fg-tk-h3">Sub-issues</span>
        {children.length > 0 ? (
          <>
            <ProgressRing value={done} max={children.length} size="sm" />
            <span className="fg-faint">
              {done}/{children.length}
            </span>
          </>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => setTitle(title === null ? "" : null)}>
          <Icon icon={PlusIcon} size={12} variant="mono" />
          Add
        </Button>
      </div>
      {children.length > 0 ? (
        <div className="fg-slab tk-clip">
          {children.map((child) => (
            <IssueRow key={child.id} issue={child} />
          ))}
        </div>
      ) : null}
      {title !== null ? (
        <form className="fg-b-row" onSubmit={add}>
          <Input
            autoFocus
            aria-label="Title of the sub-issue"
            placeholder="Title, then Enter"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && setTitle(null)}
          />
          <Button type="submit" disabled={create.pending || !title.trim()}>
            Add
          </Button>
        </form>
      ) : null}
      {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
    </div>
  );
}

function Relations(props: { found: Found }) {
  const { issue, relations } = props.found;
  const relate = useAction<typeof relateIssues>("issues.relate");
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<Linkable>("blocks");
  const [other, setOther] = useState("");
  const add = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!other.trim() || relate.pending) return;
    quiet(
      relate.run({ issue: issue.id, kind, other: other.trim().toUpperCase() }).then(() => {
        setOther("");
        setAdding(false);
      }),
    );
  };
  return (
    <div className="fg-tk-section">
      <div className="fg-tk-section-h">
        <span className="fg-tk-h3">Relations</span>
        <Button size="sm" variant="ghost" onClick={() => setAdding(!adding)}>
          <Icon icon={PlusIcon} size={12} variant="mono" />
          Add
        </Button>
      </div>
      {relations.length > 0 ? (
        <div className="fg-slab tk-clip">
          {relations.map((r) => {
            const linkable = LINKABLE.find((k) => k === r.kind);
            return (
              <IssueRow
                key={`${r.kind}-${r.issue.id}`}
                issue={r.issue}
                extra={
                  <>
                    <Badge
                      variant="outline"
                      {...(r.kind === "blockedBy" && !isClosed(r.issue.family)
                        ? { tone: "danger" as const }
                        : {})}
                    >
                      {RELATIONS[r.kind]}
                    </Badge>
                    {linkable ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={relate.pending}
                        onClick={() =>
                          quiet(
                            relate.run({
                              issue: issue.id,
                              kind: linkable,
                              other: r.issue.id,
                              remove: true,
                            }),
                          )
                        }
                      >
                        Remove
                      </Button>
                    ) : null}
                  </>
                }
              />
            );
          })}
        </div>
      ) : null}
      {adding ? (
        <form className="fg-b-row" onSubmit={add}>
          <OptionPicker
            label="Relation"
            variant="field"
            value={kind}
            onChange={setKind}
            options={LINKABLE.map((k) => ({ value: k, label: RELATIONS[k] }))}
          />
          <Input
            autoFocus
            aria-label="Key of the other issue"
            placeholder="OPS-12"
            value={other}
            onChange={(event) => setOther(event.target.value)}
          />
          <Button type="submit" disabled={relate.pending || !other.trim()}>
            Link
          </Button>
        </form>
      ) : null}
      {relate.error ? <p className="fg-ws-error">{relate.error.message}</p> : null}
    </div>
  );
}

function Timeline(props: { items: Activity; names: Names }) {
  const people = useContext(PeopleContext);
  return (
    <div className="fg-tl">
      {props.items.map((item) =>
        item.type === "comment" ? (
          <div key={item.comment.id} className="fg-tl-i">
            <Who id={item.comment.authorId} size={20} />
            <div>
              <b>{people.name(item.comment.authorId)}</b>{" "}
              <span className="fg-faint">{moment(item.at)}</span>
              <p className="tk-text">{readable(item.comment.body)}</p>
            </div>
          </div>
        ) : (
          <div key={item.entry.id} className="fg-tl-i">
            <span className="fg-tl-ic">
              <Icon
                icon={item.entry.kind === "created" ? PlusIcon : PencilIcon}
                size={12}
                variant="mono"
              />
            </span>
            <div>
              <b>{people.name(item.entry.actorId)}</b> {describe(item.entry, props.names)}{" "}
              <span className="fg-faint">{moment(item.at)}</span>
            </div>
          </div>
        ),
      )}
    </div>
  );
}

/** The milestone, among those of the issue's project; nothing while the project has none. */
function Milestone(props: {
  projectId: string;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const project = useQuery<typeof getProject>("planning.project", { projectId: props.projectId });
  const milestones = project.data?.milestones ?? [];
  if (milestones.length === 0) return null;
  return (
    <>
      <dt>Milestone</dt>
      <dd>
        <OptionPicker<string | null>
          label="Milestone"
          value={props.value}
          onChange={props.onChange}
          options={[
            { value: null, label: "No milestone" },
            ...milestones.map((m) => ({ value: m.id, label: m.name })),
          ]}
        />
      </dd>
    </>
  );
}

function Properties(props: {
  found: Found;
  cycles: { id: string; number: number; name: string | null; startsAt: string; endsAt: string }[];
  save: (change: Omit<Parameters<ReturnType<typeof useSave>>[0], "issue">) => void;
}) {
  const { issue } = props.found;
  const { save } = props;
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id;
  const team = catalog.teams.find((t) => t.id === issue.teamId);
  const statuses = catalog.statuses.filter(
    (s) => s.teamId === issue.teamId && (s.family !== "duplicate" || s.id === issue.statusId),
  );
  const scale = team?.settings.estimates.scale ?? "none";
  const points = [
    ...(team?.settings.estimates.allowZero ? [0] : []),
    ...(ESTIMATE_POINTS[scale] ?? []),
  ];
  const labels = catalog.labels.filter((l) => l.teamId === null || l.teamId === issue.teamId);
  const projects = catalog.projects.filter((p) => p.teamIds.includes(issue.teamId));
  const now = new Date().toISOString();
  return (
    <div>
      <div className="fg-tk-side-l">Properties</div>
      <dl className="fg-props">
        <dt>Status</dt>
        <dd>
          <OptionPicker
            label="Status"
            value={issue.statusId}
            onChange={(statusId) => save({ statusId })}
            options={statuses.map((s) => ({
              value: s.id,
              label: s.name,
              glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
            }))}
            placeholder="Status"
          />
        </dd>
        <dt>Priority</dt>
        <dd>
          <PriorityPicker
            value={issue.priority as PriorityLevel}
            onChange={(priority) => save({ priority })}
          />
        </dd>
        <dt>Assignee</dt>
        <dd>
          <PersonPicker
            people={people.list.map((p) => ({
              id: p.id,
              name: p.name,
              ...(p.avatar ? { src: p.avatar } : {}),
            }))}
            {...(me ? { me } : {})}
            noneLabel="No assignee"
            value={issue.assigneeId}
            onChange={(assigneeId) => save({ assigneeId })}
          />
        </dd>
        {points.length > 0 ? (
          <>
            <dt>Estimate</dt>
            <dd>
              <OptionPicker<number | null>
                label="Estimate"
                value={issue.estimate}
                onChange={(estimate) => save({ estimate })}
                options={[
                  { value: null, label: "No estimate" },
                  ...points.map((n) => ({
                    value: n,
                    label:
                      scale === "tshirt"
                        ? (TSHIRT[ESTIMATE_POINTS.tshirt!.indexOf(n)] ?? "0")
                        : `${n} ${n === 1 ? "point" : "points"}`,
                  })),
                ]}
              />
            </dd>
          </>
        ) : null}
        <dt>Due date</dt>
        <dd>
          <DatePicker
            label="Due date"
            clearable
            value={issue.dueDate}
            placeholder="No date"
            onChange={(dueDate) => save({ dueDate })}
          />
        </dd>
        {team?.settings.cycles.enabled ? (
          <>
            <dt>Cycle</dt>
            <dd>
              <CyclePicker
                clearable
                value={issue.cycleId}
                onChange={(cycleId) => save({ cycleId })}
                cycles={props.cycles
                  .filter((c) => c.endsAt > now || c.id === issue.cycleId)
                  .map((c) => ({
                    id: c.id,
                    number: c.number,
                    ...(c.name ? { name: c.name } : {}),
                    start: c.startsAt.slice(0, 10),
                    end: c.endsAt.slice(0, 10),
                  }))}
              />
            </dd>
          </>
        ) : null}
        {projects.length > 0 || issue.projectId ? (
          <>
            <dt>Project</dt>
            <dd>
              <OptionPicker<string | null>
                label="Project"
                value={issue.projectId}
                onChange={(projectId) => save({ projectId })}
                options={[
                  { value: null, label: "No project" },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ]}
              />
            </dd>
          </>
        ) : null}
        {issue.projectId ? (
          <Milestone
            projectId={issue.projectId}
            value={issue.milestoneId}
            onChange={(milestoneId) => save({ milestoneId })}
          />
        ) : null}
        {labels.length > 0 ? (
          <>
            <dt>Labels</dt>
            <dd>
              <LabelPicker
                labels={labels.map((l) => ({ value: l.id, label: l.name, color: l.color }))}
                value={issue.labelIds}
                onChange={(labelIds) => save({ labelIds })}
              />
            </dd>
          </>
        ) : null}
        {issue.sla ? (
          <>
            <dt>SLA</dt>
            <dd>
              <span className="fg-pbtn">
                {issue.sla.outcome === "achieved"
                  ? "On time"
                  : issue.sla.outcome === "failed"
                    ? "Late"
                    : `Due ${moment(String(issue.sla.breachesAt))}`}
              </span>
            </dd>
          </>
        ) : null}
        <dt>Created by</dt>
        <dd>
          <span className="fg-pbtn">
            <Who id={issue.creatorId} />
            {people.name(issue.creatorId)}
          </span>
        </dd>
      </dl>
    </div>
  );
}

/** What a page saves of an issue. */
function useSave() {
  return useAction<typeof updateIssue>("issues.update").run;
}

function Body(props: { found: Found; activity: Activity; onTyping: (typing: boolean) => void }) {
  const { found } = props;
  const { issue } = found;
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const update = useAction<typeof updateIssue>("issues.update");
  const comment = useAction<typeof commentIssue>("issues.comment");
  const cycles = useQuery<typeof listCycles>("planning.cycles", { teamId: issue.teamId });
  const [body, setBody] = useState("");
  const named = (list: readonly { id: string; name: string }[]) => (id: string) =>
    list.find((x) => x.id === id)?.name;
  const names: Names = {
    person: people.name,
    status: named(catalog.statuses),
    label: named(catalog.labels),
    project: named(catalog.projects),
    milestone: () => undefined,
    cycle: (id) => {
      const c = cycles.data?.cycles.find((x) => x.id === id);
      return c ? c.name || `Cycle ${c.number}` : undefined;
    },
  };
  const write = (text: string) => {
    setBody(text);
    props.onTyping(text.trim() !== "");
  };
  const send = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!body.trim() || comment.pending) return;
    quiet(comment.run({ issue: issue.id, body }).then(() => write("")));
  };
  const save = (change: object) => quiet(update.run({ issue: issue.id, ...change }));
  return (
    <div className="fg-tk">
      <div className="fg-tk-body">
        <div className="fg-tk-col">
          {found.parent ? (
            <Link to={`/issues/${found.parent.key}`} className="fg-faint">
              Sub-issue of {found.parent.key} {found.parent.title}
            </Link>
          ) : null}
          {issue.source ? <span className="fg-faint">{issue.source.label}</span> : null}
          <EditText
            single
            label="Title"
            className="fg-tk-title"
            value={issue.title}
            onSave={(title) => save({ title })}
          />
          <EditText
            label="Description"
            className="fg-tk-desc"
            placeholder="Add a description…"
            value={issue.description}
            onSave={(description) => save({ description })}
          />
          {update.error ? <p className="fg-ws-error">{update.error.message}</p> : null}
          <SubIssues found={found} />
          <Relations found={found} />
          <div className="fg-tk-section">
            <div className="fg-tk-row">
              <span className="fg-tk-h3">Activity</span>
            </div>
            <Timeline items={props.activity} names={names} />
            <form className="fg-composer" onSubmit={send}>
              <textarea
                aria-label="Comment"
                placeholder="Write a comment…"
                value={body}
                onChange={(event) => write(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send(event);
                }}
              />
              <div className="fg-composer-bar">
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  kbd="⌘↵"
                  disabled={comment.pending || !body.trim()}
                >
                  Comment
                </Button>
              </div>
            </form>
            {comment.error ? <p className="fg-ws-error">{comment.error.message}</p> : null}
          </div>
        </div>
      </div>
      <aside className="fg-tk-side" aria-label="Properties">
        <Properties found={found} cycles={cycles.data?.cycles ?? []} save={save} />
      </aside>
    </div>
  );
}

function More(props: { issue: Found["issue"]; me: string | null }) {
  const { issue, me } = props;
  const follow = useAction<typeof subscribeIssue>("issues.subscribe");
  const archive = useAction<typeof archiveIssue>("issues.archive");
  const trash = useAction<typeof trashIssue>("issues.trash");
  const following = me !== null && issue.subscriberIds.includes(me);
  const failure = follow.error ?? archive.error ?? trash.error;
  return (
    <>
      {failure ? <span className="fg-ws-error">{failure.message}</span> : null}
      <Button
        size="sm"
        variant="ghost"
        disabled={follow.pending}
        onClick={() => quiet(follow.run({ issue: issue.id, subscribed: !following }))}
      >
        {following ? "Unfollow" : "Follow"}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="sm" variant="ghost" aria-label="More actions" />}
        >
          <Icon icon={MoreHorizontalIcon} size={12} variant="mono" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() =>
              quiet(archive.run({ issue: issue.id, unarchive: issue.archivedAt !== null }))
            }
          >
            {issue.archivedAt ? "Bring back from the archive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            onClick={() => quiet(trash.run({ issue: issue.id }).then(() => navigate("/issues")))}
          >
            Delete, kept 30 days
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function IssuePage() {
  const { key } = useParams<{ key: string }>();
  const [liveId, setLiveId] = useState<string | undefined>(undefined);
  const [typing, setTyping] = useState(false);
  // Read again whenever someone else changes this issue or comments on it.
  const live = liveId === undefined ? undefined : { channel: "issue", key: liveId };
  const found = useQuery<typeof getIssue>("issues.get", { issue: key }, { live });
  const activity = useQuery<typeof issueActivity>("issues.activity", { issue: key }, { live });
  const me = useLauncher()?.person.id ?? null;
  const issue = found.data?.issue;
  if (issue && issue.id !== liveId) setLiveId(issue.id);
  const items = activity.data ?? [];
  const people = [
    issue?.assigneeId,
    issue?.creatorId,
    ...(found.data?.children ?? []).map((c) => c.assigneeId),
    ...(found.data?.relations ?? []).map((r) => r.issue.assigneeId),
    ...items.flatMap((i) =>
      i.type === "comment"
        ? [i.comment.authorId]
        : [
            i.entry.actorId,
            ...i.entry.changes
              .filter((c) => c.field === "assigneeId" && typeof c.to === "string")
              .map((c) => c.to as string),
          ],
    ),
  ];
  return (
    <Shell
      people={people}
      teamId={issue?.teamId}
      title={
        <>
          <Link to="/issues">Issues</Link>
          <span className="fg-faint">/</span>
          <b>{issue?.key ?? key}</b>
        </>
      }
      tools={
        issue ? (
          <>
            <Watchers issueId={issue.id} me={me} typing={typing} />
            <More issue={issue} me={me} />
          </>
        ) : null
      }
      flush
    >
      <Loading error={found.error} loading={found.loading && !found.data} />
      {found.data ? (
        <Body key={found.data.issue.id} found={found.data} activity={items} onTyping={setTyping} />
      ) : null}
    </Shell>
  );
}

export const issuePage = page(
  { name: "issue", path: "/issues/:key", title: "Issue", access: "read" },
  IssuePage,
);
