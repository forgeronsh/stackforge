// One team: its people (add, take out). The role the team gets in each app is given on the
// app's page (Apps, Access), where the app's roles are.
import { Button } from "@stackforge/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@stackforge/ui/card";
import { SelectMenu } from "@stackforge/ui/overlays";
import { page } from "@stackforge/sdk";
import { Link, useAction, useParams, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Loading, Shell, failure, Crumbs, Head } from "../../../../shared/ui/shell.tsx";
import type { setTeamMember } from "../../actions/set-team-member.action.ts";
import type { listMembers } from "../../queries/list-members.query.ts";
import type { listTeams } from "../../queries/list-teams.query.ts";

function Team() {
  const { id } = useParams<{ id: string }>();
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const members = useQuery<typeof listMembers>("people.members", {});
  const member = useAction<typeof setTeamMember>("people.setTeamMember");
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const team = teams.data?.teams.find((t) => t.id === id);
  const people = members.data?.people ?? [];
  const inTeam = people.filter((p) => team?.people.includes(p.id));
  const others = people.filter((p) => !team?.people.includes(p.id) && !p.disabled);
  const report = (e: unknown) => setError(failure(e));
  return (
    <Shell title={<Crumbs parts={[["Teams", "/teams"], [team?.name ?? id]]} />}>
      <Head
        title={team?.name ?? id}
        sub="The people of this team. Its roles in apps are set on each app."
      />
      <Loading error={teams.error} loading={teams.loading && !teams.data} />
      {error ? <p className="fg-ws-error">{error}</p> : null}
      <div className="fg-ws-stack">
        <Card className="adm-flat">
          <CardHeader>
            <CardTitle>People</CardTitle>
          </CardHeader>
          <CardContent>
            {inTeam.length === 0 ? <p className="fg-faint">Nobody yet.</p> : null}
            {inTeam.map((p) => (
              <div key={p.id} className="adm-row" style={{ justifyContent: "space-between" }}>
                <span>
                  {p.name ?? p.email} {p.name ? <span className="fg-faint">{p.email}</span> : null}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={member.pending}
                  onClick={() =>
                    void member.run({ team: id, person: p.id, member: false }).catch(report)
                  }
                >
                  Take out
                </Button>
              </div>
            ))}
            <div className="fg-ws-line" style={{ marginTop: 12 }}>
              <SelectMenu
                label="Add a person"
                placeholder="Add a person"
                options={others.map((p) => ({ value: p.id, label: p.name ?? p.email }))}
                value={adding}
                onChange={setAdding}
              />
              <Button
                size="sm"
                disabled={adding === null || member.pending}
                onClick={() =>
                  adding &&
                  void member
                    .run({ team: id, person: adding, member: true })
                    .then(() => setAdding(null))
                    .catch(report)
                }
              >
                Add
              </Button>
            </div>
          </CardContent>
        </Card>
        <p className="fg-faint">
          Give this team a role in an app from <Link to="/apps">Apps</Link>, on the app's Access
          tab.
        </p>
      </div>
    </Shell>
  );
}

export const teamPage = page(
  { name: "team", path: "/teams/:id", title: "Team", access: "read" },
  Team,
);
