// My work: what is mine, parted by what it asks of me now; what I created; what I follow.
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Pills } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { navigate, useLauncher } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";

import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import {
  Listed,
  MOST,
  ShapeTools,
  useShape,
  useShow,
  type Conditions,
} from "../../../../shared/ui/listed.tsx";
import { glyphOf, myDay } from "../../../../shared/ui/model.ts";
import { NewTeam } from "../../../../shared/ui/new-team.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { AddIssue, Frame, inTasks } from "../../../../shared/ui/shell.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";
import type { today } from "../../queries/today.query.ts";

const FAMILIES: Conditions["families"] = [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
];
const ASKED = {
  assigned: { assigneeIds: ["me"] },
  created: { creatorId: "me" },
  following: { subscriberId: "me" },
} satisfies Record<string, Conditions>;

function MyWork() {
  const catalog = useContext(CatalogContext);
  const me = useLauncher()?.person.id ?? "";
  const tools = useTools();
  const shape = useShape();
  const [show, setShow] = useShow(["assigned", "created", "following"]);
  const [founding, setFounding] = useState(false);
  const conditions: Conditions = { ...ASKED[show], families: FAMILIES };
  const found = useRead<typeof listIssues>(
    "issues.list",
    { ...conditions, orderBy: "updated", limit: MOST },
    { live: "issues" },
  );
  const day = useRead<typeof today>("issues.today", { limit: 200 }, { live: "issues" });
  // What I follow because it is mine is already under Assigned.
  const issues = show === "following" ? found.data?.filter((i) => i.assigneeId !== me) : found.data;
  const waiting = new Set([
    ...(day.data?.mine ?? []).filter((i) => i.blockedBy.length > 0).map((i) => i.id),
    ...(issues ?? [])
      .filter((i) => {
        const status = catalog.statuses.find((s) => s.id === i.statusId);
        return glyphOf(i.family, status?.name) === "review";
      })
      .map((i) => i.id),
  ]);
  const teamIds = catalog.teams.map((t) => t.id);
  const first = catalog.teams.find((t) => t.memberIds.includes(me)) ?? catalog.teams[0];
  const newIssue = (
    <Button variant="primary" onClick={() => tools.create()}>
      New issue
    </Button>
  );
  const nothing = !first ? (
    <EmptyView
      scene="parts"
      title="No team yet"
      text={
        catalog.admin
          ? "Issues belong to a team. Create the first one."
          : "An admin of Tasks creates the first one."
      }
      action={
        catalog.admin ? (
          <Button variant="primary" onClick={() => setFounding(true)}>
            New team
          </Button>
        ) : null
      }
    />
  ) : show === "assigned" ? (
    <EmptyView
      scene="done"
      title="All done"
      text="Nothing is waiting for you today."
      action={
        <Button onClick={() => navigate(`/teams/${first.key}`)}>See the team's issues</Button>
      }
    />
  ) : show === "created" ? (
    <EmptyView
      scene="tray"
      title="Nothing here yet"
      text="Issues you create show up in this list."
      action={newIssue}
    />
  ) : (
    <EmptyView
      scene="tray"
      title="Nothing here yet"
      text="Follow an issue to hear what happens to it."
    />
  );

  return (
    <Frame
      people={issues?.map((i) => i.assigneeId) ?? []}
      start={{ assigneeId: me || null }}
      title={
        <>
          <b>My work</b>
          <Pills
            label="Which issues"
            value={show}
            onChange={setShow}
            options={[
              { value: "assigned", label: "Assigned" },
              { value: "created", label: "Created" },
              { value: "following", label: "Following" },
            ]}
          />
        </>
      }
      actions={
        <>
          <ShapeTools shape={shape} teamIds={teamIds} sections={show === "assigned"} />
          <AddIssue />
        </>
      }
    >
      <Listed
        key={show}
        issues={issues}
        shape={shape}
        teamIds={teamIds}
        conditions={conditions}
        teamId={null}
        empty={nothing}
        {...(show === "assigned"
          ? {
              sections: (left) =>
                myDay(left, {
                  waiting,
                  now: new Date().toISOString(),
                  closed: shape.display.closed,
                }),
            }
          : {})}
      />
      {founding ? <NewTeam onClose={() => setFounding(false)} /> : null}
    </Frame>
  );
}

export const myWorkPage = page(
  { name: "my-work", path: "/", title: "My work", access: "read" },
  inTasks(MyWork),
);
