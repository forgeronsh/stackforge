// Apps: what is installed, the ones with a version that waits first.
import { page } from "@stackforge/sdk";
import { navigate, useQuery } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Table } from "@stackforge/ui/table";

import {
  EVERYONE,
  aboutOf,
  dayOf,
  grantOf,
  isSystem,
  makerOf,
  people,
  peopleOf,
} from "../../../../shared/ui/org.ts";
import { AddButton, Mark } from "../../../../shared/ui/parts.tsx";
import { Administration, Page, useHere } from "../../../../shared/ui/shell.tsx";
import type { getOverview } from "../../queries/get-overview.query.ts";

function Apps() {
  const { org } = useHere();
  const states = useQuery<typeof getOverview>("apps.overview", {});
  const stateOf = (id: string) => states.data?.find((s) => s.app === id);
  return (
    <Page
      title="Apps"
      layout="list"
      action={<AddButton onClick={() => navigate("/marketplace")}>Add an app</AddButton>}
    >
      <Table
        label="Apps"
        className="ad-table ad-apps"
        rows={org.apps.toSorted((a, b) => Number(b.waiting) - Number(a.waiting))}
        rowKey={(a) => a.id}
        onRowClick={(a) => navigate(`/apps/${a.id}${a.waiting ? "/versions" : ""}`)}
        columns={[
          {
            key: "name",
            header: "App",
            render: (a) => (
              <span className="ad-name">
                <Mark app={a} />
                <span className="ad-one">
                  <b>{a.name}</b>
                  <small>{aboutOf(org, a)}</small>
                </span>
              </span>
            ),
          },
          {
            key: "waiting",
            header: "",
            render: (a) =>
              a.waiting ? (
                <Badge tone="info">{stateOf(a.id)?.waiting?.version ?? "An update"} waits</Badge>
              ) : null,
          },
          {
            key: "open",
            header: "Open to",
            render: (a) => (
              <span className="ad-q">
                {isSystem(a) || grantOf(a, EVERYONE) ? "Everyone" : people(peopleOf(org, a).length)}
              </span>
            ),
          },
          {
            key: "maker",
            header: "Made by",
            render: (a) => <span className="ad-q">{makerOf(a.app_id)}</span>,
          },
          {
            key: "since",
            header: "Updated",
            align: "end",
            render: (a) => {
              const since = stateOf(a.id)?.live_since;
              return since ? <span className="ad-q">{dayOf(since)}</span> : null;
            },
          },
          {
            key: "version",
            header: "Version",
            align: "end",
            render: (a) => <span className="ad-q">{a.version}</span>,
          },
        ]}
      />
    </Page>
  );
}

export const appsPage = page({ name: "apps", path: "/apps", title: "Apps", access: "read" }, () => (
  <Administration title="Apps">
    <Apps />
  </Administration>
));
