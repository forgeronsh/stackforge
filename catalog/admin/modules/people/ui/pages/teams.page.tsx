// Teams: every team with its people; a new team from its name. A team's page gives its people
// and its roles in each app.
import { Badge, Button, Dialog, Field, Input } from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { useState } from "react";

import { Empty, Loading, Shell, failure } from "../../../../shared/ui/shell.tsx";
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
      <Loading error={teams.error} loading={teams.loading && !teams.data} />
      {teams.data && list.length === 0 ? (
        <Empty
          scene="parts"
          title="No team"
          description="Make a team, then give it roles in apps."
        />
      ) : null}
      {list.map((team) => (
        <Link key={team.id} to={`/teams/${team.id}`} className="ad-row">
          <span className="ad-title">{team.name}</span>
          {BUILT_IN.has(team.id) ? <Badge>Built in</Badge> : null}
          <span className="ad-meta">
            {team.people.length} {team.people.length === 1 ? "person" : "people"}
          </span>
        </Link>
      ))}
      {creating ? <NewTeam onClose={() => setCreating(false)} /> : null}
    </Shell>
  );
}

export const teamsPage = page(
  { name: "teams", path: "/teams", title: "Teams", access: "read" },
  Teams,
);
