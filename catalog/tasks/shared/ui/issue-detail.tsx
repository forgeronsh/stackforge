// One issue as an assistant shows it in the conversation: its title, its marks, the buttons that
// move it along, and a line to comment. A card holds it alone; a panel holds it beside a list.
// It reaches the app only through queries and actions, as the person who opened the view.
import { Button } from "@stackforge/ui/button";
import "@stackforge/ui/styles.css";
import { useAction, useQuery } from "@stackforge/sdk/views";
import { useState } from "react";

import type { getTeam } from "../../modules/teams/index.ts";
import type { commentIssue } from "../../modules/issues/actions/comment-issue.action.ts";
import type { updateIssue } from "../../modules/issues/actions/update-issue.action.ts";
import type { getIssue } from "../../modules/issues/queries/get-issue.query.ts";
import type { listPeople } from "../../modules/teams/index.ts";
import { IssueMarks } from "./issue-marks.tsx";
import { PeopleContext, peopleOf } from "./people.tsx";

/** The statuses a person moves an issue to from a card: the next steps of the workflow. */
const STEPS = [
  { family: "started", label: "Start" },
  { family: "completed", label: "Done" },
  { family: "canceled", label: "Cancel" },
] as const;

export function IssueDetail(props: { issueKey: string }) {
  const found = useQuery<typeof getIssue>("issues.get", { issue: props.issueKey });
  const issue = found.data?.issue;
  const team = useQuery<typeof getTeam>("teams.get", { team: issue?.teamId ?? "" });
  const update = useAction<typeof updateIssue>("issues.update");
  const comment = useAction<typeof commentIssue>("issues.comment");
  const [body, setBody] = useState("");
  const people = useQuery<typeof listPeople>("teams.people", {
    ids: issue?.assigneeId ? [issue.assigneeId] : [],
  });

  if (found.error) return <p role="alert">{found.error.message}</p>;
  if (!issue) return <p className="fg-faint">Loading…</p>;
  const statuses = team.data?.statuses ?? [];
  const current = statuses.find((s) => s.id === issue.statusId);
  const move = (family: string) => {
    const target = statuses.find((s) => s.family === family);
    if (target) void update.run({ issue: issue.key, statusId: target.id }).catch(() => {});
  };
  const send = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!body.trim()) return;
    await comment.run({ issue: issue.key, body }).then(
      () => setBody(""),
      () => {},
    );
  };
  return (
    <div className="tk-view">
      <PeopleContext value={peopleOf(people.data)}>
        <IssueMarks issue={issue} status={current?.name ?? ""} />
      </PeopleContext>
      <h4 className="fg-tk-title">{issue.title}</h4>
      {issue.description ? <p className="fg-tk-desc tk-view-desc">{issue.description}</p> : null}
      <div className="tk-view-row">
        {STEPS.filter((step) => step.family !== issue.family).map((step) => (
          <Button
            key={step.family}
            size="sm"
            variant={step.family === "completed" ? "primary" : "secondary"}
            disabled={update.pending || statuses.length === 0}
            onClick={() => move(step.family)}
          >
            {step.label}
          </Button>
        ))}
      </div>
      {update.error ? <p role="alert">{update.error.message}</p> : null}
      <form className="tk-view-row" onSubmit={send}>
        <input
          className="tk-view-input"
          aria-label="Comment"
          placeholder="Write a comment…"
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <Button size="sm" type="submit" disabled={comment.pending || body.trim() === ""}>
          Send
        </Button>
      </form>
      {comment.error ? <p role="alert">{comment.error.message}</p> : null}
    </div>
  );
}
