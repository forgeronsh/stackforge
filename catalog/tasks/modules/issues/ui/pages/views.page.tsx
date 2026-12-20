// Saved views: the person's own and the shared ones. Opening one lists its issues; "Save as
// view" on a filter is in the list of issues.
import { Badge } from "@stackforge/ui/badge";
import { page } from "@stackforge/sdk";
import { Link, useLocation, useQuery } from "@stackforge/sdk/pages";

import { IssueBoard, IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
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
            <Link to="/views">Views</Link>
            <span className="fg-faint">/</span>
            <b>{view.name}</b>
          </>
        ) : (
          <b>Views</b>
        )
      }
      flush
    >
      <div className="fg-list">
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
              <Empty
                scene="tray"
                title="No saved views"
                description="A view keeps a filter and a layout, for you or your team."
              />
            ) : null}
            {(views.data ?? []).map((v) => (
              <Link key={v.id} to={`/views?view=${v.id}`} className="fg-irow">
                <span aria-hidden="true" />
                <span aria-hidden="true" />
                <span className="fg-irow-id">{v.display.layout}</span>
                <span aria-hidden="true" />
                <span className="fg-irow-t">{v.name}</span>
                <span className="fg-irow-meta">
                  {v.shared ? (
                    <Badge variant="outline">Shared</Badge>
                  ) : (
                    <Badge variant="outline">Private</Badge>
                  )}
                </span>
              </Link>
            ))}
          </>
        )}
      </div>
    </Shell>
  );
}

export const viewsPage = page(
  { name: "views", path: "/views", title: "Views", access: "read" },
  Views,
);
