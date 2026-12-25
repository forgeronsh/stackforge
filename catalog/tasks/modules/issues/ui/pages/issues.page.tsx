// Every issue the person can read, or theirs (?mine=1), one team or all, in the shape they
// choose: tabs, filters, grouping, list or board.
import { Select } from "@stackforge/ui/select";
import { page } from "@stackforge/sdk";
import { navigate, useLocation, useQuery } from "@stackforge/sdk/pages";
import { useContext } from "react";

import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { Explorer } from "../../../../shared/ui/explorer.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listIssues } from "../../queries/list-issues.query.ts";

function TeamSelect() {
  const { search } = useLocation();
  const { teams } = useContext(CatalogContext);
  const choose = (id: string) => {
    const next = new URLSearchParams(search);
    if (id) next.set("team", id);
    else next.delete("team");
    navigate(`/issues?${next.toString()}`, { replace: true });
  };
  return (
    <Select
      aria-label="Team"
      value={search.get("team") ?? ""}
      onChange={(event) => choose(event.target.value)}
      options={[
        { value: "", label: "Every team" },
        ...teams.map((t) => ({ value: t.id, label: t.name })),
      ]}
    />
  );
}

function Issues() {
  const { search } = useLocation();
  const mine = search.get("mine") === "1";
  const teamId = search.get("team") ?? "";
  const layout = search.get("layout");
  const issues = useQuery<typeof listIssues>(
    "issues.list",
    {
      ...(mine ? { assigneeIds: ["me"] } : {}),
      ...(teamId ? { teamId } : {}),
      limit: 500,
    },
    { live: "issues" },
  );
  return (
    <Shell
      title={<b>{mine ? "My issues" : "All issues"}</b>}
      flush
      people={issues.data?.map((i) => i.assigneeId) ?? []}
      teamId={teamId || undefined}
    >
      <Loading error={issues.error} loading={issues.loading && !issues.data} />
      {issues.data ? (
        <Explorer
          key={`${mine}`}
          tabs
          issues={issues.data}
          teamId={teamId || null}
          tools={<TeamSelect />}
          {...(layout === "board" ? { display: { layout } } : {})}
          empty={
            <Empty
              scene="tray"
              title="No issues here"
              description="File the first one with New issue: it lands in the team's backlog."
            />
          }
        />
      ) : null}
    </Shell>
  );
}

export const issuesPage = page(
  { name: "issues", path: "/issues", title: "Issues", access: "read" },
  Issues,
);
