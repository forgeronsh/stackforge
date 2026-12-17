// One issue: its title and description, its activity and comments, and on the right the
// properties a click changes (status, priority, due date), with its sub-issues and links.
import {
  Button,
  PriorityPicker,
  Select,
  StatusGlyph,
  Textarea,
  type PriorityLevel,
} from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useAction, useParams, useQuery } from "@stackforge/sdk/pages";
import { useState, type FormEvent } from "react";

import { Due, glyphOf, IssueRow } from "../../../../shared/ui/issues.tsx";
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
  const found = useQuery<typeof getIssue>("issues.get", { issue: key });
  const issue = found.data?.issue;
  const team = useQuery<typeof getTeam>("teams.get", { team: issue?.teamId ?? "" });
  const activity = useQuery<typeof issueActivity>("issues.activity", { issue: key });
  const update = useAction<typeof updateIssue>("issues.update");
  const comment = useAction<typeof commentIssue>("issues.comment");
  const [body, setBody] = useState("");

  const statuses = team.data?.statuses ?? [];
  const statusName = statuses.find((s) => s.id === issue?.statusId)?.name ?? "";
  const send = async (event: FormEvent) => {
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
          <Link to="/issues">Issues</Link> / {issue?.key ?? key}
        </>
      }
    >
      <Loading error={found.error} loading={found.loading && !found.data} />
      {issue ? (
        <div className="tk-issue">
          <article>
            <h2>{issue.title}</h2>
            {issue.description ? <p className="tk-desc">{issue.description}</p> : null}
            {found.data && found.data.children.length > 0 ? (
              <section>
                <div className="tk-group">Sub-issues</div>
                {found.data.children.map((child) => (
                  <IssueRow key={child.id} issue={child} />
                ))}
              </section>
            ) : null}
            <div className="tk-activity">
              {(activity.data ?? []).map((item) =>
                item.type === "comment" ? (
                  <div key={item.comment.id} className="tk-comment">
                    <header>
                      <b>{item.comment.authorId}</b> {when(item.at)}
                    </header>
                    {item.comment.body}
                  </div>
                ) : (
                  <div key={item.entry.id} className="tk-event">
                    {item.entry.actorId} {item.entry.kind}
                    {item.entry.changes.length > 0
                      ? ` ${item.entry.changes.map((c) => c.field).join(", ")}`
                      : ""}{" "}
                    · {when(item.at)}
                  </div>
                ),
              )}
              <form className="tk-compose" onSubmit={send}>
                <Textarea
                  aria-label="Comment"
                  placeholder="Leave a comment…"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                />
                <div>
                  <Button type="submit" size="sm" disabled={comment.pending || !body.trim()}>
                    Comment
                  </Button>
                </div>
              </form>
            </div>
          </article>
          <aside>
            <div className="tk-prop">
              <span>Status</span>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <StatusGlyph status={glyphOf(issue.family, statusName)} size={14} />
                <Select
                  aria-label="Status"
                  value={issue.statusId}
                  onChange={(event) =>
                    void update
                      .run({ issue: issue.id, statusId: event.target.value })
                      .catch(() => {})
                  }
                  options={statuses.map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
            </div>
            <div className="tk-prop">
              <span>Priority</span>
              <PriorityPicker
                variant="field"
                value={issue.priority as PriorityLevel}
                onChange={(level) =>
                  void update.run({ issue: issue.id, priority: level }).catch(() => {})
                }
              />
            </div>
            <div className="tk-prop">
              <span>Assignee</span>
              <span>{issue.assigneeId ?? "Nobody"}</span>
            </div>
            <div className="tk-prop">
              <span>Due</span>
              <input
                type="date"
                aria-label="Due date"
                value={issue.dueDate ?? ""}
                onChange={(event) =>
                  void update
                    .run({ issue: issue.id, dueDate: event.target.value || null })
                    .catch(() => {})
                }
              />
              <Due date={issue.dueDate} />
            </div>
            {issue.sla ? (
              <div className="tk-prop">
                <span>SLA</span>
                <span>
                  {issue.sla.outcome ?? "breaches"} {when(issue.sla.breachesAt)}
                </span>
              </div>
            ) : null}
            {found.data && found.data.relations.length > 0 ? (
              <div className="tk-prop">
                <span>Links</span>
                {found.data.relations.map((r) => (
                  <Link key={r.issue.id} to={`/issues/${r.issue.key}`}>
                    {r.kind} {r.issue.key}
                  </Link>
                ))}
              </div>
            ) : null}
            {update.error ? <p className="tk-error">{update.error.message}</p> : null}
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
