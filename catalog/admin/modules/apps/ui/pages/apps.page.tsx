// Apps: every app of the Organization, its version, and a mark on the ones whose new version
// waits for an approval.
import { AppMark } from "@stackforge/ui/blocks/workspace";
import { Badge } from "@stackforge/ui/badge";
import { Switch } from "@stackforge/ui/controls";
import { page } from "@stackforge/sdk";
import { Link, useAction, useQuery } from "@stackforge/sdk/pages";

import { Empty, Head, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { setTrustPolicy } from "../../actions/set-trust-policy.action.ts";
import type { getTrustPolicy } from "../../queries/get-trust-policy.query.ts";
import type { listApps } from "../../queries/list-apps.query.ts";

function Apps() {
  const apps = useQuery<typeof listApps>("apps.list", {});
  const list = apps.data ?? [];
  const policy = useQuery<typeof getTrustPolicy>("apps.trust", {});
  const setPolicy = useAction<typeof setTrustPolicy>("apps.setTrust");
  return (
    <Shell title="Apps">
      <Head title="Apps" sub="Every app of the Organization, its version, and who opens it." />
      <Loading error={apps.error} loading={apps.loading && !apps.data} />
      {policy.data ? (
        <div className="fg-slab fg-ws-card">
          <div className="fg-ws-row-link">
            <span className="fg-ws-row-t">
              <span>Only Official and Partner apps</span>
              <span className="fg-faint">
                Refuse versions made by a Developer. Apps already installed keep running.
              </span>
            </span>
            <Switch
              aria-label="Only Official and Partner apps"
              checked={policy.data.only_trusted}
              disabled={setPolicy.pending}
              onCheckedChange={(on: boolean) =>
                void setPolicy.run({
                  only_trusted: on,
                  official_builds_only: policy.data?.official_builds_only ?? false,
                })
              }
            />
          </div>
          <div className="fg-ws-row-link">
            <span className="fg-ws-row-t">
              <span>Only apps built by Forgeron Cloud</span>
              <span className="fg-faint">
                Refuse versions a developer built themselves, even counter-signed by Forgeron. Apps
                already installed keep running.
              </span>
            </span>
            <Switch
              aria-label="Only apps built by Forgeron Cloud"
              checked={policy.data.official_builds_only}
              disabled={setPolicy.pending}
              onCheckedChange={(on: boolean) =>
                void setPolicy.run({
                  only_trusted: policy.data?.only_trusted ?? false,
                  official_builds_only: on,
                })
              }
            />
          </div>
        </div>
      ) : null}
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
