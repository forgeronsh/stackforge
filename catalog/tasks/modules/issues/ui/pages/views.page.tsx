// Saved views: the person's own and the shared ones. Opening one lists its issues; "Save as
// view" on a filter is in the list of issues.
import { Badge, EmptyState } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useLocation, useQuery } from "@stackforge/sdk/pages";

import { IssueBoard, IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listViews } from "../../../views/index.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

function Views() {
  const views = useQuery<typeof listViews>("views.list", {});
  const open = useLocation().search.get("view");
  const view = views.data?.find((v) => v.id === open);
  const issues = useQuery<typeof listIssues>("issues.list", {
    ...(open ? { viewId: open } : { families: ["triage"], limit: 1 }),
    ...(view ? { orderBy: view.display.orderBy, limit: 500 } : {}),
  });
  return (
    <Shell
      title={
        view ? (
          <>
            <Link to="/views">Views</Link> / {view.name}
          </>
        ) : (
          "Views"
        )
      }
    >
      <Loading error={views.error} loading={views.loading && !views.data} />
      {view ? (
        issues.data ? (
          view.display.layout === "board" ? (
            <IssueBoard issues={issues.data} />
          ) : (
            <IssueGroups issues={issues.data} />
          )
        ) : null
      ) : (
        <>
          {views.data?.length === 0 ? (
            <div className="tk-pad">
              <EmptyState
                variant="hatch"
                title="No saved views"
                description="A view keeps a filter and a layout, for you or your team."
              />
            </div>
          ) : null}
          {(views.data ?? []).map((v) => (
            <Link key={v.id} to={`/views?view=${v.id}`} className="tk-row">
              <span className="tk-title">{v.name}</span>
              <span className="tk-meta">
                {v.shared ? <Badge tone="info">Shared</Badge> : <Badge>Private</Badge>}
                <span>{v.display.layout}</span>
              </span>
            </Link>
          ))}
        </>
      )}
    </Shell>
  );
}

export const viewsPage = page(
  { name: "views", path: "/views", title: "Views", access: "read" },
  Views,
);
