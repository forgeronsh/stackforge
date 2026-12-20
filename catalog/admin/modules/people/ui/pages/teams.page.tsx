// Teams: every team with its people; a new team from its name. A team's page gives its people
// and its roles in each app.
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Field, Input } from "@stackforge/ui/form";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Empty, Loading, Shell, failure, Head } from "../../../../shared/ui/shell.tsx";
import type { putTeam } from "../../actions/put-team.action.ts";
import type { listTeams } from "../../queries/list-teams.query.ts";

const BUILT_IN = new Set(["admin", "developer"]);

function NewTeam(props: { onClose: () => void }) {
  const put = useAction<typeof putTeam>("people.putTeam");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = () =>
    put
      .run({ name })
      .then((team) => navigate(`/teams/${team.id}`))
      .catch((e: unknown) => setError(failure(e)));
  return (
    <Dialog
      title="New team"
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={put.pending || name.trim() === ""} onClick={create}>
            Create
          </Button>
        </>
      }
    >
      <Field label="Name" error={error ?? undefined}>
        {(control) => (
          <Input
            {...control}
            value={name}
            autoFocus
            onChange={(e) => setName(e.currentTarget.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

function Teams() {
  const teams = useQuery<typeof listTeams>("people.teams", {});
  const [creating, setCreating] = useState(false);
  const list = teams.data?.teams ?? [];
  return (
    <Shell
      title="Teams"
      tools={
        <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
          New team
        </Button>
      }
    >
      <Head title="Teams" sub="A team gets apps, with a role in each. A person gets teams." />
      <Loading error={teams.error} loading={teams.loading && !teams.data} />
      {teams.data && list.length === 0 ? (
        <Empty
          scene="parts"
          title="No team"
          description="Make a team, then give it roles in apps."
        />
      ) : null}
      {list.length > 0 ? (
        <div className="fg-ws-cards">
          {list.map((team) => (
            <Link key={team.id} to={`/teams/${team.id}`} className="fg-slab">
              <span className="fg-b-row">
                <b>{team.name}</b>
                <span className="fg-sp">
                  {BUILT_IN.has(team.id) ? <Badge variant="outline">Built in</Badge> : null}
                </span>
              </span>
              <span className="fg-faint">
                {team.people.length} {team.people.length === 1 ? "person" : "people"}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
      {creating ? <NewTeam onClose={() => setCreating(false)} /> : null}
    </Shell>
  );
}

export const teamsPage = page(
  { name: "teams", path: "/teams", title: "Teams", access: "read" },
  Teams,
);
