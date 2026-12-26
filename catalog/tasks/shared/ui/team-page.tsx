// A page about the team of the address (`/teams/OPS/...`): it is drawn once the team is known.
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { navigate, useParams } from "@stackforge/sdk/pages";
import { useContext, type ComponentType } from "react";

import { CatalogContext, type TeamInfo } from "./catalog.ts";
import { Frame, inTasks } from "./shell.tsx";

export const forTeam = (Page: ComponentType<{ team: TeamInfo }>) =>
  inTasks(() => {
    const catalog = useContext(CatalogContext);
    const key = useParams<{ team: string }>().team.toUpperCase();
    const team = catalog.teams.find((t) => t.key === key);
    if (team) return <Page key={team.id} team={team} />;
    return (
      <Frame title={<b>{catalog.ready ? key : ""}</b>}>
        {catalog.ready ? (
          <EmptyView
            scene="lost"
            title="No such team"
            text="It was archived, or it is private."
            action={<Button onClick={() => navigate("/")}>Go to My work</Button>}
          />
        ) : null}
      </Frame>
    );
  });
