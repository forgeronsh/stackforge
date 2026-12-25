// The triage of a team: what comes from outside waits here for a yes, a no, or "we have it".
import { CheckListIcon, CustomerSupportIcon } from "@forgeron/icons";
import { EmptyView, NoteRow } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";

import { CatalogContext, type TeamInfo } from "../../../../shared/ui/catalog.ts";
import { Detail, More } from "../../../../shared/ui/detail.tsx";
import { ago, twinOf, type IssueLike } from "../../../../shared/ui/model.ts";
import { Lead, Reader } from "../../../../shared/ui/patterns.tsx";
import { PeopleContext } from "../../../../shared/ui/people.tsx";
import { PickIssue } from "../../../../shared/ui/pick-issue.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { Frame, Loading } from "../../../../shared/ui/shell.tsx";
import { forTeam } from "../../../../shared/ui/team-page.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type { acceptIssue } from "../../actions/accept-issue.action.ts";
import type { declineIssue } from "../../actions/decline-issue.action.ts";
import type { markDuplicate } from "../../actions/mark-duplicate.action.ts";
import type { updateIssue } from "../../actions/update-issue.action.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";
import type { triageQueue } from "../../queries/triage-queue.query.ts";

function Queue({ team }: { team: TeamInfo }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const tools = useTools();
  const queue = useRead<typeof triageQueue>(
    "issues.triage",
    { teamId: team.id },
    { live: "issues" },
  );
  const others = useRead<typeof listIssues>("issues.list", { teamId: team.id, limit: 500 });
  const accept = useAction<typeof acceptIssue>("issues.accept").run;
  const decline = useAction<typeof declineIssue>("issues.decline").run;
  const duplicate = useAction<typeof markDuplicate>("issues.markDuplicate").run;
  const update = useAction<typeof updateIssue>("issues.update").run;
  const [chosen, setChosen] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [picking, setPicking] = useState(false);

  if (!queue.data) return <Loading error={queue.error} loading={queue.loading} />;
  const waiting = tools.shown(queue.data);
  const issue = waiting.find((i) => i.id === chosen) ?? waiting[0];
  if (!issue)
    return (
      <EmptyView
        scene="done"
        title="Triage is empty"
        text="Everything that came in has an answer."
        action={<Button onClick={() => navigate(`/teams/${team.key}`)}>See the issues</Button>}
      />
    );
  const statuses = catalog.statuses.filter((s) => s.teamId === team.id);
  const triage = statuses.find((s) => s.family === "triage");
  /** The next one takes its place; the undo puts it back in the queue. */
  const answer = (work: () => Promise<unknown>, said: string, undo?: () => Promise<unknown>) => {
    const at = waiting.indexOf(issue);
    setChosen((waiting[at + 1] ?? waiting[at - 1])?.id ?? null);
    setReading(false);
    const back = () => update({ issue: issue.id, ...(triage ? { statusId: triage.id } : {}) });
    tools.leave([issue.id], work, `${issue.key} ${said}`, undo ?? back);
  };
  const merge = (other: IssueLike) =>
    answer(
      () => duplicate({ issue: issue.id, of: other.id }),
      `merged into ${other.key}`,
      () => duplicate({ issue: issue.id, of: other.id, undo: true }),
    );
  const twin = twinOf(issue.title, others.data ?? [], issue.id);
  const first = statuses.find((s) => s.id === team.defaultStatusId)?.name;
  return (
    <>
      <Reader
        title={issue.key}
        reading={reading}
        onBack={() => setReading(false)}
        list={waiting.map((i) => (
          <NoteRow
            key={i.id}
            {...(i.source
              ? { icon: i.source.kind === "helpdesk" ? CustomerSupportIcon : CheckListIcon }
              : { who: people.name(i.creatorId) })}
            title={i.title}
            text={`From ${i.source?.label ?? people.name(i.creatorId)}`}
            when={ago(i.createdAt)}
            open={i.id === issue.id}
            onOpen={() => {
              setChosen(i.id);
              setReading(true);
            }}
          />
        ))}
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>
              Duplicate
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => answer(() => decline({ issue: issue.id }), "declined")}
            >
              Decline
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                answer(
                  () => accept({ issue: issue.id }),
                  first ? `accepted, now in ${first}` : "accepted",
                )
              }
            >
              Accept
            </Button>
            <More issue={issue} />
          </>
        }
      >
        <Detail
          key={issue.key}
          issueKey={issue.key}
          seed={issue}
          onOpen={(key) => navigate(`/issues/${key}`)}
          lead={
            twin ? (
              <Lead
                action={
                  <Button size="sm" onClick={() => merge(twin)}>
                    Merge
                  </Button>
                }
              >
                Looks like {twin.key}, {twin.title}
              </Lead>
            ) : null
          }
        />
      </Reader>
      {picking ? (
        <PickIssue
          title={`${issue.key} is the same as`}
          self={issue.id}
          onClose={() => setPicking(false)}
          onPick={merge}
        />
      ) : null}
    </>
  );
}

function Triage({ team }: { team: TeamInfo }) {
  const queue = useRead<typeof triageQueue>("issues.triage", { teamId: team.id });
  return (
    <Frame
      start={{ teamId: team.id }}
      people={queue.data?.map((i) => i.creatorId) ?? []}
      title={
        <>
          <Link to={`/teams/${team.key}`}>{team.name}</Link>
          <b>Triage</b>
        </>
      }
    >
      <Queue team={team} />
    </Frame>
  );
}

export const triagePage = page(
  { name: "triage", path: "/teams/:team/triage", title: "Triage", access: "read" },
  forTeam(Triage),
);
