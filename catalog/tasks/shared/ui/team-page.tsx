// A page about one team: it asks the server for nothing until a team is known.
import { useQuery } from "@stackforge/sdk/pages";
import { Select } from "@stackforge/ui/select";
import { type ReactNode, useState } from "react";

import type { listTeams } from "../../modules/teams/index.ts";
import { Loading, Shell } from "./shell.tsx";

export function TeamPage(props: {
  title: ReactNode;
  children: (teamId: string, picker: ReactNode) => ReactNode;
}) {
  const teams = useQuery<typeof listTeams>("teams.list", {});
  const [chosen, setChosen] = useState("");
  const teamId = chosen || teams.data?.[0]?.id;
  if (!teamId) {
    return (
      <Shell title={props.title}>
        <Loading error={teams.error} loading={!teams.data} />
        {teams.data ? <p className="fg-faint">You are in no team yet.</p> : null}
      </Shell>
    );
  }
  return props.children(
    teamId,
    <Select
      aria-label="Team"
      value={teamId}
      onChange={(event) => setChosen(event.target.value)}
      options={(teams.data ?? []).map((t) => ({ value: t.id, label: `${t.key} · ${t.name}` }))}
    />,
  );
}
