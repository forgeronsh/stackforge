// One issue: its title and description, its activity and comments, and on the right the
// properties a click changes (status, priority, due date), with its sub-issues and links.
import { PencilIcon, PlusIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { DatePicker } from "@stackforge/ui/overlays";
import { Icon } from "@stackforge/ui/icon";
import { OptionPicker, PriorityPicker } from "@stackforge/ui/pickers";
import { StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { page } from "@stackforge/sdk";
import { Link, useAction, useLauncher, useParams, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { glyphOf, IssueRow } from "../../../../shared/ui/issues.tsx";
import { Watchers } from "../../../../shared/ui/presence.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { getTeam } from "../../../teams/index.ts";
import type { commentIssue } from "../../actions/comment-issue.action.ts";
import type { updateIssue } from "../../actions/update-issue.action.ts";
import type { getIssue } from "../../queries/get-issue.query.ts";
import type { issueActivity } from "../../queries/issue-activity.query.ts";

const when = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function IssuePage() {
  const { key } = useParams<{ key: string }>();
  const [liveId, setLiveId] = useState<string | undefined>(undefined);
  // Read again whenever someone else changes this issue or comments on it.
  const live = liveId === undefined ? undefined : { channel: "issue", key: liveId };
  const found = useQuery<typeof getIssue>("issues.get", { issue: key }, { live });
  const issue = found.data?.issue;
  if (issue && issue.id !== liveId) setLiveId(issue.id);
  const team = useQuery<typeof getTeam>("teams.get", { team: issue?.teamId ?? "" });
  const activity = useQuery<typeof issueActivity>("issues.activity", { issue: key }, { live });
  const launcher = useLauncher();
  const update = useAction<typeof updateIssue>("issues.update");
  const comment = useAction<typeof commentIssue>("issues.comment");
  const [body, setBody] = useState("");

  const statuses = team.data?.statuses ?? [];
  const statusName = statuses.find((s) => s.id === issue?.statusId)?.name ?? "";
  const send = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!body.trim()) return;
    await comment.run({ issue: key, body }).then(
      () => setBody(""),
      () => {},
    );
  };

  return (
    <Shell
      title={
        <>
          <Link to="/issues">Issues</Link>
          <span className="fg-faint">/</span>
          <b>{issue?.key ?? key}</b>
        </>
      }
      tools={
        issue ? (
          <Watchers
            issueId={issue.id}
            me={launcher?.person.id ?? null}
            typing={body.trim() !== ""}
          />
        ) : null
      }
      flush
    >
      <Loading error={found.error} loading={found.loading && !found.data} />
      {issue ? (
        <div className="fg-tk">
          <div className="fg-tk-body">
            <div className="fg-tk-col">
              <h4 className="fg-tk-title">{issue.title}</h4>
              {issue.description ? <p className="fg-tk-desc">{issue.description}</p> : null}
              {found.data && found.data.children.length > 0 ? (
                <div className="fg-tk-section">
                  <div className="fg-tk-section-h">
                    <span className="fg-tk-h3">Sub-issues</span>
                  </div>
                  <div className="fg-slab" style={{ overflow: "hidden" }}>
                    {found.data.children.map((child) => (
                      <IssueRow key={child.id} issue={child} />
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="fg-tk-section">
                <div className="fg-tk-row">
                  <span className="fg-tk-h3">Activity</span>
                </div>
                <div className="fg-tl">
                  {(activity.data ?? []).map((item) =>
                    item.type === "comment" ? (
                      <div key={item.comment.id} className="fg-tl-i">
                        <Avatar name={item.comment.authorId} size={20} />
                        <div>
                          <b>{item.comment.authorId}</b>{" "}
                          <span className="fg-faint">{when(item.at)}</span>
                          <p>{item.comment.body}</p>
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
                          <b>{item.entry.actorId}</b> {item.entry.kind}
                          {item.entry.changes.length > 0
                            ? ` ${item.entry.changes.map((c) => c.field).join(", ")}`
                            : ""}{" "}
                          <span className="fg-faint">{when(item.at)}</span>
                        </div>
                      </div>
                    ),
                  )}
                </div>
                <form className="fg-composer" onSubmit={send}>
                  <textarea
                    aria-label="Comment"
                    placeholder="Write a comment…"
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
                        void send(event);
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
              </div>
            </div>
          </div>
          <aside className="fg-tk-side" aria-label="Properties">
            <div>
              <div className="fg-tk-side-l">Properties</div>
              <dl className="fg-props">
                <dt>Status</dt>
                <dd>
                  <OptionPicker
                    label="Status"
                    value={issue.statusId}
                    onChange={(statusId) =>
                      statusId && void update.run({ issue: issue.id, statusId }).catch(() => {})
                    }
                    options={statuses.map((s) => ({
                      value: s.id,
                      label: s.name,
                      glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
                    }))}
                    placeholder={statusName || "Status"}
                  />
                </dd>
                <dt>Priority</dt>
                <dd>
                  <PriorityPicker
                    value={issue.priority as PriorityLevel}
                    onChange={(level) =>
                      void update.run({ issue: issue.id, priority: level }).catch(() => {})
                    }
                  />
                </dd>
                <dt>Assignee</dt>
                <dd>
                  <span className="fg-pbtn">
                    {issue.assigneeId ? (
                      <Avatar name={issue.assigneeId} size={16} />
                    ) : (
                      <Avatar name="" size={16} variant="empty" />
                    )}
                    {issue.assigneeId ?? "Nobody"}
                  </span>
                </dd>
                <dt>Due date</dt>
                <dd>
                  <DatePicker
                    label="Due date"
                    clearable
                    value={issue.dueDate}
                    placeholder="No date"
                    onChange={(dueDate) =>
                      void update.run({ issue: issue.id, dueDate }).catch(() => {})
                    }
                  />
                </dd>
                {issue.sla ? (
                  <>
                    <dt>SLA</dt>
                    <dd>
                      <span className="fg-pbtn">
                        {issue.sla.outcome ?? "breaches"} {when(issue.sla.breachesAt)}
                      </span>
                    </dd>
                  </>
                ) : null}
              </dl>
            </div>
            {found.data && found.data.relations.length > 0 ? (
              <div>
                <div className="fg-tk-side-l">Links</div>
                <div className="fg-tk-section" style={{ gap: 6 }}>
                  {found.data.relations.map((r) => (
                    <Link key={r.issue.id} to={`/issues/${r.issue.key}`}>
                      {r.kind} {r.issue.key}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
            {update.error ? <p className="fg-ws-error">{update.error.message}</p> : null}
          </aside>
        </div>
      ) : null}
    </Shell>
  );
}

export const issuePage = page(
  { name: "issue", path: "/issues/:key", title: "Issue", access: "read" },
  IssuePage,
);
