// Apps: every app of the Organization, its version, and a mark on the ones whose new version
// waits for an approval.
import { Badge } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useQuery } from "@stackforge/sdk/pages";

import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listApps } from "../../queries/list-apps.query.ts";

function Apps() {
  const apps = useQuery<typeof listApps>("apps.list", {});
  const list = apps.data ?? [];
  return (
    <Shell title="Apps">
      <Loading error={apps.error} loading={apps.loading && !apps.data} />
      {apps.data && list.length === 0 ? (
        <Empty scene="tray" title="No app yet" description="Deploy an app: it shows up here." />
      ) : null}
      {list.map((app) => (
        <Link key={app.id} to={`/apps/${app.id}`} className="ad-row">
          <span className="ad-title">
            {app.name} <span className="ad-cell-dim">{app.app_id}</span>
          </span>
          {app.waiting ? (
            <Badge tone="warning" dot>
              Waiting for approval
            </Badge>
          ) : null}
          <span className="ad-meta ad-mono">{app.version}</span>
        </Link>
      ))}
    </Shell>
  );
}

export const appsPage = page({ name: "apps", path: "/apps", title: "Apps", access: "read" }, Apps);
