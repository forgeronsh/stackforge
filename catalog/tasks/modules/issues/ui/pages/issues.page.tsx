// Every issue the person can read, or theirs (?mine=1), one team or all: a list grouped by
// status or a board. A line at the top files a new issue in the team chosen.
import { Button } from "@stackforge/ui/button";
import { Input } from "@stackforge/ui/form";
import { Segmented } from "@stackforge/ui/controls";
import { Select } from "@stackforge/ui/select";
import { page } from "@stackforge/sdk";
import { navigate, useAction, useLocation, useQuery } from "@stackforge/sdk/pages";
import { useState, type FormEvent } from "react";

import { IssueBoard, IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listTeams } from "../../../teams/index.ts";
import type { createIssue } from "../../actions/create-issue.action.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

function Issues() {
  const { search } = useLocation();
  const mine = search.get("mine") === "1";
  const teamId = search.get("team") ?? "";
  const [layout, setLayout] = useState(search.get("layout") ?? "list");
  const [title, setTitle] = useState("");
  const teams = useQuery<typeof listTeams>("teams.list", {});
  const issues = useQuery<typeof listIssues>(
    "issues.list",
    {
      ...(mine ? { assigneeIds: ["me"] } : {}),
      ...(teamId ? { teamId } : {}),
      limit: 500,
    },
    { live: "issues" },
  );
  const create = useAction<typeof createIssue>("issues.create");
  const fileIn = teamId || teams.data?.[0]?.id || "";

  const setTeam = (id: string) => {
    const next = new URLSearchParams(search);
    if (id) next.set("team", id);
    else next.delete("team");
    navigate(`/issues?${next.toString()}`, { replace: true });
  };
  const file = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !fileIn) return;
    await create.run({ teamId: fileIn, title }).then(
      () => setTitle(""),
      () => {},
    );
  };

  return (
    <Shell title={<b>{mine ? "My issues" : "All issues"}</b>} flush>
      <div className="fg-tb fg-tb-sub">
        {fileIn ? (
          <form className="fg-b-row fg-grow" onSubmit={file}>
            <Input
              aria-label="New issue"
              placeholder="New issue title, then Enter"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={create.pending || !title.trim()}
            >
              Create
            </Button>
          </form>
        ) : null}
        <span className="fg-tb-end">
          <Select
            aria-label="Team"
            value={teamId}
            onChange={(event) => setTeam(event.target.value)}
            options={[
              { value: "", label: "Every team" },
              ...(teams.data ?? []).map((t) => ({ value: t.id, label: `${t.key} · ${t.name}` })),
            ]}
          />
          <Segmented
            label="Layout"
            size="sm"
            value={layout}
            onChange={setLayout}
            options={[
              { value: "list", label: "List" },
              { value: "board", label: "Board" },
            ]}
          />
        </span>
      </div>
      {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
      <Loading error={issues.error} loading={issues.loading && !issues.data} />
      {issues.data ? (
        layout === "board" ? (
          <IssueBoard issues={issues.data} />
        ) : (
          <div className="fg-list">
            {issues.data.length === 0 ? (
              <Empty
                scene="tray"
                title="No issues here"
                description="File the first one above: it lands in the team's backlog."
              />
            ) : null}
            <IssueGroups issues={issues.data} />
          </div>
        )
      ) : null}
    </Shell>
  );
}

export const issuesPage = page(
  { name: "issues", path: "/issues", title: "Issues", access: "read" },
  Issues,
);
