// Apps: every app of the Organization, its version, and a mark on the ones whose new version
// waits for an approval.
import { AppMark, Badge } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useQuery } from "@stackforge/sdk/pages";

import { Empty, Head, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listApps } from "../../queries/list-apps.query.ts";

function Apps() {
  const apps = useQuery<typeof listApps>("apps.list", {});
  const list = apps.data ?? [];
  return (
    <Shell title="Apps">
      <Head title="Apps" sub="Every app of the Organization, its version, and who opens it." />
      <Loading error={apps.error} loading={apps.loading && !apps.data} />
      {apps.data && list.length === 0 ? (
        <Empty scene="tray" title="No app yet" description="Deploy an app: it shows up here." />
      ) : null}
      {list.length > 0 ? (
        <div className="fg-slab fg-ws-card">
          {list.map((app) => (
            <Link key={app.id} to={`/apps/${app.id}`} className="fg-ws-row-link">
              <AppMark
                app={{ name: app.name }}
                size={24}
                system={app.app_id === "forgeron.admin"}
              />
              <span className="fg-ws-row-t">
                <span>{app.name}</span>
                <span className="fg-faint fg-mono">{app.app_id}</span>
              </span>
              {app.waiting ? (
                <Badge tone="warning" dot>
                  Waiting for approval
                </Badge>
              ) : null}
              <span className="fg-faint fg-mono">{app.version}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </Shell>
  );
}

export const appsPage = page({ name: "apps", path: "/apps", title: "Apps", access: "read" }, Apps);
