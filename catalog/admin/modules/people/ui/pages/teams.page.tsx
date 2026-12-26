// Teams: each with its people and the apps it opens.
import { page } from "@stackforge/sdk";
import { navigate } from "@stackforge/sdk/pages";
import { AvatarGroup } from "@stackforge/ui/identity";
import { Table } from "@stackforge/ui/table";
import { useState } from "react";

import { givenApps, grantOf, inTeam, people, personName } from "../../../../shared/ui/org.ts";
import { AddButton, Mark } from "../../../../shared/ui/parts.tsx";
import { Administration, Page, useHere } from "../../../../shared/ui/shell.tsx";
import { TeamName } from "../team-name.tsx";

function Teams() {
  const { org } = useHere();
  const [adding, setAdding] = useState(false);
  return (
    <Page
      title="Teams"
      layout="list"
      action={<AddButton onClick={() => setAdding(true)}>New team</AddButton>}
    >
      <Table
        label="Teams"
        className="ad-table"
        rows={org.teams}
        rowKey={(t) => t.id}
        onRowClick={(t) => navigate(`/teams/${t.id}`)}
        columns={[
          {
            key: "name",
            header: "Team",
            render: (t) => (
              <span className="ad-one">
                <b>{t.name}</b>
                <small>{people(inTeam(org, t.id).length)}</small>
              </span>
            ),
          },
          {
            key: "people",
            header: "Members",
            render: (t) => (
              <AvatarGroup names={inTeam(org, t.id).map(personName)} max={5} size={20} />
            ),
          },
          {
            key: "apps",
            header: "Apps",
            render: (t) => (
              <span className="ad-stack">
                {givenApps(org)
                  .filter((a) => grantOf(a, `team:${t.id}`))
                  .map((a) => (
                    <Mark key={a.id} app={a} size={18} />
                  ))}
              </span>
            ),
          },
        ]}
      />
      {adding ? (
        <TeamName onClose={() => setAdding(false)} onDone={(id) => navigate(`/teams/${id}`)} />
      ) : null}
    </Page>
  );
}

export const teamsPage = page(
  { name: "teams", path: "/teams", title: "Teams", access: "read" },
  () => (
    <Administration title="Teams">
      <Teams />
    </Administration>
  ),
);
