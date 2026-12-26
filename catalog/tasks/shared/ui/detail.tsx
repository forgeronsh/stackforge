// One issue, the same everywhere: beside a list, in the inbox and the triage, and on its page.
// What it says, its properties, its parts and links, what happened, one place to answer.
import {
  ArchiveIcon,
  ArrowDown01Icon,
  ArrowExpand01Icon,
  ArrowUp01Icon,
  Attachment01Icon,
  Cancel01Icon,
  Contact01Icon,
  Copy01Icon,
  CustomerSupportIcon,
  Delete02Icon,
  FileTextIcon,
  LinkIcon,
  MoreHorizontalIcon,
  Notification01Icon,
  NotificationOff01Icon,
  PlusIcon,
  UserGroupIcon,
  ZapIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { EmptyView, RowPick, SidePanel } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { StatusGlyph } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { OptionPicker } from "@stackforge/ui/pickers";
import { navigate, useAction, useLauncher, type ResultOf } from "@stackforge/sdk/pages";
import { useContext, useEffect, useState, type ReactNode } from "react";

import type { commentIssue } from "../../modules/issues/actions/comment-issue.action.ts";
import type { createIssue } from "../../modules/issues/actions/create-issue.action.ts";
import type { moveIssue } from "../../modules/issues/actions/move-issue.action.ts";
import type { relateIssues } from "../../modules/issues/actions/relate-issues.action.ts";
import type { subscribeIssue } from "../../modules/issues/actions/subscribe-issue.action.ts";
import type { getIssue } from "../../modules/issues/queries/get-issue.query.ts";
import type { issueActivity } from "../../modules/issues/queries/issue-activity.query.ts";
import type { listCycles } from "../../modules/planning/index.ts";
import { describe, partsOf, type Names } from "./activity.ts";
import { CatalogContext, statusesOf } from "./catalog.ts";
import { Composer } from "./composer.tsx";
import { EditText } from "./edit-text.tsx";
import { chip, Fields, line } from "./fields.tsx";
import { TimeLeft } from "./issues.tsx";
import { ago, glyphOf, isClosed, type IssueLike } from "./model.ts";
import { PeopleContext, Who } from "./people.tsx";
import { PickIssue } from "./pick-issue.tsx";
import { Watchers } from "./presence.tsx";
import { useRead } from "./read.ts";
import { useTools, type Item } from "./use-tools.ts";
import { usePeople } from "./use-people.ts";

type Found = ResultOf<typeof getIssue>;
type Activity = ResultOf<typeof issueActivity>;

const RELATIONS = {
  blocks: "Blocks",
  blockedBy: "Waits for",
  related: "Related to",
  duplicateOf: "Same as",
  duplicatedBy: "Same as",
} as const;
const LINKABLE = ["blocks", "blockedBy", "related"] as const;
type Linkable = (typeof LINKABLE)[number];

const LINKS: Record<string, IconDefinition> = {
  helpdesk: CustomerSupportIcon,
  crm: Contact01Icon,
  knowledge: FileTextIcon,
  file: Attachment01Icon,
};

/** Another issue named inside one: its status, its title, what it is to this one. */
function Mention(props: {
  issue: IssueLike;
  note?: string;
  onOpen: (key: string) => void;
  end?: ReactNode;
}) {
  const { issue } = props;
  const catalog = useContext(CatalogContext);
  const { set } = useTools();
  const name = catalog.statuses.find((s) => s.id === issue.statusId)?.name;
  return (
    <div
      className="fg-ap-row tk-mention"
      role="button"
      tabIndex={0}
      aria-label={`${issue.key} ${issue.title}`}
      onClick={() => props.onOpen(issue.key)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) props.onOpen(issue.key);
      }}
    >
      <RowPick title={name ?? ""}>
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
        >
          <StatusGlyph status={glyphOf(issue.family, name)} size={12} />
        </OptionPicker>
      </RowPick>
      <span className="fg-ap-t" data-closed={isClosed(issue.family) ? "" : undefined}>
        {issue.title}
      </span>
      <span className="fg-ap-meta">
        {props.note}
        {props.end}
      </span>
    </div>
  );
}

function SubIssues(props: {
  issue: Item;
  children: readonly IssueLike[];
  adding: boolean;
  onAdding: (on: boolean) => void;
  onOpen: (key: string) => void;
}) {
  const { issue } = props;
  const tools = useTools();
  const create = useAction<typeof createIssue>("issues.create");
  const children = tools.shown(props.children);
  if (children.length === 0 && !props.adding) return null;
  const done = children.filter((c) => c.family === "completed").length;
  const add = (field: HTMLInputElement) => {
    const title = field.value.trim();
    if (!title) return;
    field.value = "";
    create
      .run({ teamId: issue.teamId, title, parentId: issue.id, projectId: issue.projectId })
      .catch((error: unknown) => {
        field.value = title;
        tools.fail(error);
      });
  };
  return (
    <section className="fg-ap-sec">
      <div className="fg-ap-sec-h">
        Sub-issues
        {children.length > 0 ? (
          <span className="tk-count">
            {done}/{children.length}
          </span>
        ) : null}
        <span className="fg-ap-end">
          <IconButton
            icon={PlusIcon}
            label="Add a sub-issue"
            size="sm"
            onClick={() => props.onAdding(true)}
          />
        </span>
      </div>
      {children.map((child) => (
        <Mention
          key={child.id}
          issue={child}
          onOpen={props.onOpen}
          end={<Who id={child.assigneeId} size={20} />}
        />
      ))}
      {props.adding ? (
        <input
          className="tk-inline"
          autoFocus
          aria-label="New sub-issue"
          placeholder="What has to be done? Enter to add"
          maxLength={255}
          onBlur={(event) => {
            add(event.currentTarget);
            props.onAdding(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) add(event.currentTarget);
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.value = "";
              props.onAdding(false);
            }
          }}
        />
      ) : null}
    </section>
  );
}

function Linked(props: { found: Found; onOpen: (key: string) => void; onAdd: () => void }) {
  const { issue, relations } = props.found;
  const tools = useTools();
  const relate = useAction<typeof relateIssues>("issues.relate").run;
  if (relations.length === 0 && issue.links.length === 0) return null;
  const change = (kind: Linkable, other: string, remove: boolean) =>
    relate({ issue: issue.id, kind, other, remove });
  return (
    <section className="fg-ap-sec">
      <div className="fg-ap-sec-h">
        Linked
        <span className="fg-ap-end">
          <IconButton icon={PlusIcon} label="Link an issue" size="sm" onClick={props.onAdd} />
        </span>
      </div>
      {relations.map((r) => {
        const kind = LINKABLE.find((k) => k === r.kind);
        return (
          <Mention
            key={`${r.kind}-${r.issue.id}`}
            issue={r.issue}
            note={RELATIONS[r.kind]}
            onOpen={props.onOpen}
            end={
              kind ? (
                <IconButton
                  className="tk-unlink"
                  icon={Cancel01Icon}
                  label={`Remove the link with ${r.issue.key}`}
                  size="sm"
                  onClick={(event) => {
                    event.stopPropagation();
                    change(kind, r.issue.id, true).then(
                      () =>
                        tools.say(`Link with ${r.issue.key} removed`, () => {
                          change(kind, r.issue.id, false).catch(tools.fail);
                        }),
                      tools.fail,
                    );
                  }}
                />
              ) : null
            }
          />
        );
      })}
      {issue.links.map((l) => {
        const inside = (
          <>
            <Icon icon={LINKS[l.kind] ?? LinkIcon} size={12} variant="mono" className="fg-faint" />
            <span className="fg-ap-t">{l.label}</span>
          </>
        );
        return l.kind === "url" && /^https?:/.test(l.ref) ? (
          <a
            key={l.ref}
            className="fg-ap-row tk-mention"
            href={l.ref}
            target="_blank"
            rel="noreferrer"
          >
            {inside}
          </a>
        ) : (
          <div key={`${l.kind}-${l.ref}`} className="fg-ap-row tk-mention">
            {inside}
          </div>
        );
      })}
    </section>
  );
}

function Timeline(props: { issue: Item; items: Activity; sending: string | null }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id ?? null;
  const cycles = useRead<typeof listCycles>("planning.cycles", { teamId: props.issue.teamId });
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
      return c ? (c.name ?? `Cycle ${c.number}`) : undefined;
    },
  };
  const message = (key: string, authorId: string | null, when: string, body: string) => (
    <div key={key} className="fg-ap-msg">
      <Who id={authorId} size={20} />
      <span>
        <b>{people.name(authorId)}</b>
        <time>{when}</time>
      </span>
      <p>
        {partsOf(body).map((part, index) =>
          part.mention ? <mark key={index}>{part.text}</mark> : part.text,
        )}
      </p>
    </div>
  );
  return (
    <>
      {props.items.map((item) =>
        item.type === "comment" ? (
          message(item.comment.id, item.comment.authorId, ago(item.at), item.comment.body)
        ) : (
          <div key={item.entry.id} className="fg-ap-ev">
            <Icon
              icon={item.entry.kind === "created" ? PlusIcon : ZapIcon}
              size={12}
              variant="mono"
            />
            <span>
              <b>{people.name(item.entry.actorId)}</b> {describe(item.entry, names)}
              {item.entry.kind === "created" && props.issue.source
                ? ` (${props.issue.source.label})`
                : ""}
              , {ago(item.at)}
            </span>
          </div>
        ),
      )}
      {props.sending ? message("sending", me, "Now", props.sending) : null}
    </>
  );
}

const peopleIn = (found: Found | undefined, items: Activity) => [
  found?.issue.assigneeId,
  found?.issue.creatorId,
  ...(found?.children ?? []).map((c) => c.assigneeId),
  ...items.flatMap((i) =>
    i.type === "comment"
      ? [i.comment.authorId]
      : [
          i.entry.actorId,
          ...i.entry.changes.flatMap((c) =>
            c.field === "assigneeId" && typeof c.to === "string" ? [c.to] : [],
          ),
        ],
  ),
];

/** Mount it again (`key`) for another issue. */
export function Detail(props: {
  issueKey: string;
  /** The issue as the list has it: drawn at once, while the rest comes. */
  seed?: Item | undefined;
  /** On its own page: the properties in a column on the right. */
  page?: boolean;
  /** Where the words and the place to answer go; one above the other by default. */
  frame?: (body: ReactNode, foot: ReactNode) => ReactNode;
  /** Advice above the title. */
  lead?: ReactNode;
  onOpen: (key: string) => void;
}) {
  const tools = useTools();
  const [typing, setTyping] = useState(false);
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState<Linkable | "ask" | null>(null);
  const [sent, setSent] = useState<{ body: string; after: number } | null>(null);
  const comment = useAction<typeof commentIssue>("issues.comment").run;
  const relate = useAction<typeof relateIssues>("issues.relate").run;

  const id = props.seed?.id;
  const [liveId, setLiveId] = useState(id);
  // Read again whenever someone else changes this issue or comments on it.
  const live = liveId === undefined ? undefined : { channel: "issue", key: liveId };
  const found = useRead<typeof getIssue>("issues.get", { issue: props.issueKey }, { live });
  const activity = useRead<typeof issueActivity>(
    "issues.activity",
    { issue: props.issueKey },
    { live },
  );
  const known = found.data?.issue ?? props.seed;
  if (known && known.id !== liveId) setLiveId(known.id);
  const items = activity.data ?? [];
  const people = usePeople(peopleIn(found.data, items));

  if (!known) {
    const nothing = found.error ? (
      <EmptyView
        scene="lost"
        title="This issue cannot be opened"
        text="It was deleted, or its team is private."
      />
    ) : null;
    return props.frame ? props.frame(nothing, null) : nothing;
  }
  // Its own page still shows an issue on its way out: its Undo is in the toast.
  const issue = tools.shown([known])[0] ?? known;
  const change = (values: Parameters<typeof tools.set>[1]) => tools.set(issue, values);
  const comments = items.filter((i) => i.type === "comment").length;

  const composer = (
    <Composer
      onTyping={setTyping}
      onSend={(body) => {
        setSent({ body, after: comments });
        return comment({ issue: issue.id, body }).then(
          () => true,
          (error: unknown) => {
            setSent(null);
            tools.fail(error);
            return false;
          },
        );
      }}
    />
  );
  const words = (
    <>
      {props.lead}
      {found.data?.parent ? (
        <button
          type="button"
          className="tk-parent"
          onClick={() => props.onOpen(found.data!.parent!.key)}
        >
          Part of {found.data.parent.key} {found.data.parent.title}
        </button>
      ) : null}
      <EditText
        single
        label="Title"
        className="fg-ap-title"
        maxLength={255}
        value={issue.title}
        onSave={(title) => change({ title })}
      />
      {props.page ? null : (
        <div className="fg-ap-chips">
          <Fields issue={issue} set={change} wrap={chip} />
        </div>
      )}
      {issue.sla && issue.sla.outcome === null ? (
        <div className="tk-sla">
          <TimeLeft sla={issue.sla} long />
        </div>
      ) : null}
      <EditText
        label="Description"
        className="fg-ap-desc"
        placeholder="Add a description"
        value={issue.description}
        onSave={(description) => change({ description })}
      />
      <SubIssues
        issue={issue}
        children={found.data?.children ?? []}
        adding={adding}
        onAdding={setAdding}
        onOpen={props.onOpen}
      />
      {found.data ? (
        <Linked found={found.data} onOpen={props.onOpen} onAdd={() => setLinking("ask")} />
      ) : null}
      {found.data ? (
        <div className="tk-addsub">
          {found.data.children.length === 0 && !adding ? (
            <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
              <Icon icon={PlusIcon} size={12} variant="mono" />
              Add a sub-issue
            </Button>
          ) : null}
          <ActionMenu
            label="Link an issue"
            open={linking === "ask"}
            onOpenChange={(open: boolean) => setLinking(open ? "ask" : null)}
            trigger={
              <Button size="sm" variant="ghost">
                <Icon icon={LinkIcon} size={12} variant="mono" />
                Link an issue
              </Button>
            }
            items={LINKABLE.map((k) => ({ id: k, label: RELATIONS[k] }))}
            // The menu closes after it chose: the window opens once it has.
            onSelect={(kind) => setTimeout(() => setLinking(kind as Linkable))}
          />
        </div>
      ) : null}
      <section className="fg-ap-act">
        <div className="fg-ap-sec-h">
          Activity
          <Watchers issueId={issue.id} typing={typing} />
        </div>
        <Timeline
          issue={issue}
          items={items}
          sending={sent && comments <= sent.after ? sent.body : null}
        />
      </section>
      {props.page ? composer : null}
      {linking !== null && linking !== "ask" ? (
        <PickIssue
          title={`${issue.key} ${RELATIONS[linking].toLowerCase()}`}
          self={issue.id}
          onClose={() => setLinking(null)}
          onPick={(other) => {
            relate({ issue: issue.id, kind: linking, other: other.id }).catch(tools.fail);
          }}
        />
      ) : null}
    </>
  );
  const body = (
    <div className="fg-ap-d">
      <div className="fg-ap-d-col">{words}</div>
    </div>
  );
  return (
    <PeopleContext value={people}>
      {props.page ? (
        <div className="fg-ap-page">
          {body}
          <aside className="fg-ap-props" aria-label="Properties">
            <dl className="fg-ap-propc">
              <Fields issue={issue} set={change} wrap={line} />
            </dl>
          </aside>
        </div>
      ) : props.frame ? (
        props.frame(words, composer)
      ) : (
        <>
          {body}
          <div className="fg-ap-foot">{composer}</div>
        </>
      )}
    </PeopleContext>
  );
}

/** What else can be done to an issue. `onGone` runs when it leaves: archived or deleted. */
export function More(props: { issue: Item; onGone?: () => void }) {
  const { issue } = props;
  const catalog = useContext(CatalogContext);
  const me = useLauncher()?.person.id ?? "";
  const tools = useTools();
  const follow = useAction<typeof subscribeIssue>("issues.subscribe").run;
  const move = useAction<typeof moveIssue>("issues.move").run;
  const following = issue.subscriberIds.includes(me);
  const teams = catalog.teams.filter((t) => t.id !== issue.teamId);
  const run = (id: string) => {
    if (id === "link")
      navigator.clipboard
        .writeText(`${window.location.origin}/issues/${issue.key}`)
        .then(() => tools.say("Link copied"), tools.fail);
    else if (id === "copy") {
      const { sla: _sla, statusId, family: _family, ...same } = issue;
      const statusName = catalog.statuses.find((s) => s.id === statusId)?.name ?? "";
      const { title, description, teamId, priority, assigneeId, dueDate } = same;
      const { labelIds, projectId, milestoneId, cycleId, estimate } = same;
      tools.create({
        ...{ title, description, teamId, priority, assigneeId, dueDate, statusName },
        ...{ labelIds, projectId, milestoneId, cycleId, estimate },
      });
    } else if (id === "follow")
      follow({ issue: issue.id, subscribed: !following }).then(
        () => tools.say(following ? "You no longer follow this issue" : "You follow this issue"),
        tools.fail,
      );
    else if (id.startsWith("move:"))
      move({ issue: issue.id, teamId: id.slice(5) }).then((moved) => {
        tools.say(
          `${issue.key} is now ${moved.key}`,
          () => navigate(`/issues/${moved.key}`),
          "Open",
        );
        props.onGone?.();
      }, tools.fail);
    else {
      if (id === "archive") tools.archive([issue]);
      else tools.trash(issue);
      props.onGone?.();
    }
  };
  return (
    <ActionMenu
      label={`Actions of ${issue.key}`}
      align="end"
      trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
      items={[
        { id: "link", label: "Copy the link", icon: LinkIcon },
        { id: "copy", label: "Copy as a new issue", icon: Copy01Icon },
        {
          id: "follow",
          label: following ? "Stop following" : "Follow",
          icon: following ? NotificationOff01Icon : Notification01Icon,
        },
        ...(teams.length > 0
          ? [
              {
                id: "move",
                label: "Move to a team",
                icon: UserGroupIcon,
                items: teams.map((t) => ({ id: `move:${t.id}`, label: t.name })),
              },
            ]
          : []),
        { separator: true },
        { id: "archive", label: "Archive", icon: ArchiveIcon, disabled: issue.archivedAt !== null },
        { id: "delete", label: "Delete", icon: Delete02Icon, danger: true },
      ]}
      onSelect={run}
    />
  );
}

/** The same, for an issue known by its key alone. */
export function MoreOf(props: { issueKey: string }) {
  const found = useRead<typeof getIssue>("issues.get", { issue: props.issueKey });
  return found.data ? <More issue={found.data.issue} /> : null;
}

/** The panel: an issue beside the list it came from. The arrows follow the order of the list. */
export function Side(props: {
  issueKey: string;
  seed: Item | undefined;
  onOpen: (key: string) => void;
  onClose: () => void;
}) {
  const { issueKey, onOpen, onClose } = props;
  const [near, setNear] = useState<readonly string[]>([]);
  useEffect(() => {
    const keys = [
      ...document.querySelectorAll<HTMLElement>(".fg-ap-main [data-id], .fg-ap-main [data-card]"),
    ].map((row) => row.dataset.id ?? row.dataset.card!);
    setNear((was) => (was.join() === keys.join() ? was : keys));
  });
  const at = near.indexOf(issueKey);
  const previous = near[at - 1];
  const next = at < 0 ? undefined : near[at + 1];
  const bar = (
    <>
      <span className="fg-ap-bar-id">{issueKey}</span>
      <span className="fg-ap-end">
        <IconButton
          icon={ArrowUp01Icon}
          label="Previous issue"
          size="sm"
          disabled={!previous}
          onClick={() => previous && onOpen(previous)}
        />
        <IconButton
          icon={ArrowDown01Icon}
          label="Next issue"
          size="sm"
          disabled={!next}
          onClick={() => next && onOpen(next)}
        />
        <IconButton
          icon={ArrowExpand01Icon}
          label="Open the page"
          size="sm"
          onClick={() => navigate(`/issues/${issueKey}`)}
        />
        {props.seed ? <More issue={props.seed} onGone={onClose} /> : null}
        <IconButton icon={Cancel01Icon} label="Close" size="sm" onClick={onClose} />
      </span>
    </>
  );
  return (
    <Detail
      key={issueKey}
      issueKey={issueKey}
      seed={props.seed}
      onOpen={onOpen}
      frame={(body, foot) => (
        <SidePanel label={issueKey} bar={bar} foot={foot} onClose={onClose}>
          {body}
        </SidePanel>
      )}
    />
  );
}
