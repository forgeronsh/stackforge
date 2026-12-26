// The issues of a team: the ones in hand, the backlog, or all of them.
import { Settings02Icon } from "@forgeron/icons";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { Pills } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { navigate } from "@stackforge/sdk/pages";

import type { TeamInfo } from "../../../../shared/ui/catalog.ts";
import {
  Listed,
  MOST,
  ShapeTools,
  useShape,
  useShow,
  type Conditions,
} from "../../../../shared/ui/listed.tsx";
import { subCounts } from "../../../../shared/ui/model.ts";
import { useRead } from "../../../../shared/ui/read.ts";
import { AddIssue, Frame } from "../../../../shared/ui/shell.tsx";
import { forTeam } from "../../../../shared/ui/team-page.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";

const ALL: NonNullable<Conditions["families"]> = [
  "started",
  "unstarted",
  "backlog",
  "completed",
  "canceled",
];

function Team({ team }: { team: TeamInfo }) {
  const tools = useTools();
  const shape = useShape();
  const [show, setShow] = useShow(["active", "backlog", "all"]);
  // Everything at once: a tab answers at once, and sub-issues are counted, closed ones included.
  const found = useRead<typeof listIssues>(
    "issues.list",
    { teamId: team.id, families: ALL, orderBy: "updated", limit: MOST },
    { live: "issues" },
  );
  // A board shows the whole workflow: its last columns are where cards go.
  const families: NonNullable<Conditions["families"]> =
    show === "backlog"
      ? ["backlog"]
      : show === "active" && shape.display.layout === "list"
        ? ["started", "unstarted"]
        : ALL;
  const issues =
    found.data &&
    // By the status on screen: an issue moved a moment ago is already elsewhere.
    tools.shown(found.data).filter((i) => families.some((family) => family === i.family));
  return (
    <Frame
      start={{ teamId: team.id }}
      people={found.data?.map((i) => i.assigneeId) ?? []}
      title={
        <>
          <b>{team.name}</b>
          <Pills
            label="Which issues"
            value={show}
            onChange={setShow}
            options={[
              { value: "active", label: "Active" },
              { value: "backlog", label: "Backlog" },
              { value: "all", label: "All" },
            ]}
          />
        </>
      }
      actions={
        <>
          <ShapeTools shape={shape} teamIds={[team.id]} />
          <IconButton
            className="fg-ap-not-phone"
            icon={Settings02Icon}
            label={`Settings of ${team.name}`}
            size="sm"
            onClick={() => navigate(`/teams/${team.key}/settings`)}
          />
          <AddIssue />
        </>
      }
    >
      <Listed
        key={show}
        issues={issues}
        subs={found.data && subCounts(found.data)}
        shape={shape}
        teamIds={[team.id]}
        teamId={team.id}
        conditions={{ families }}
        empty={
          <EmptyView
            scene="tray"
            title={show === "active" ? "Nothing in hand" : "Nothing here yet"}
            text={
              show === "active"
                ? "Issues to do and in progress show up in this list."
                : "Issues you add show up in this list."
            }
            action={
              <Button variant="primary" onClick={() => tools.create()}>
                New issue
              </Button>
            }
          />
        }
      />
    </Frame>
  );
}

export const teamPage = page(
  { name: "team", path: "/teams/:team", title: "Team", access: "read" },
  forTeam(Team),
);
