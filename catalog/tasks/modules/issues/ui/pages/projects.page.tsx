// Projects under the goal they serve: as a list, or on a timeline.
import { Calendar01Icon, PlusIcon } from "@forgeron/icons";
import { EmptyView, ListGroup, ListRow } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Icon } from "@stackforge/ui/icon";
import { DatePicker, SelectMenu } from "@stackforge/ui/overlays";
import { PersonPicker } from "@stackforge/ui/pickers";
import { Pills, ProgressRing } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useLauncher, type ResultOf } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";
import { CatalogContext } from "../../../../shared/ui/catalog.ts";
import { pickable } from "../../../../shared/ui/fields.tsx";
import { useShow } from "../../../../shared/ui/listed.tsx";
import { shortDay, today } from "../../../../shared/ui/model.ts";
import { BarButton } from "../../../../shared/ui/patterns.tsx";
import { PeopleContext, Who } from "../../../../shared/ui/people.tsx";
import { Health, ProjectMark, type ProjectItem } from "../../../../shared/ui/project.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { Frame, inTasks, Loading } from "../../../../shared/ui/shell.tsx";
import { bar, months, place } from "../../../../shared/ui/timeline.ts";
import type { createProject, listInitiatives, listProjects } from "../../../planning/index.ts";
import type { projectsProgress } from "../../queries/projects-progress.query.ts";

type Progress = ResultOf<typeof projectsProgress>;

/** The projects by goal, then those that serve none. */
function byGoal(projects: readonly ProjectItem[], goals: ResultOf<typeof listInitiatives>) {
  const known = new Set(goals.map((g) => g.id));
  const parts = goals.map((g) => ({
    id: g.id,
    label: g.name,
    projects: projects.filter((p) => p.initiativeIds.includes(g.id)),
  }));
  const free = projects.filter((p) => !p.initiativeIds.some((id) => known.has(id)));
  return [
    ...parts,
    { id: "", label: goals.length > 0 ? "Without a goal" : "All projects", projects: free },
  ].filter((part) => part.projects.length > 0);
}

function NewProject(props: { onClose: () => void }) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id ?? null;
  const create = useAction<typeof createProject>("planning.createProject");
  const mine = catalog.teams.find((t) => t.memberIds.includes(me ?? "")) ?? catalog.teams[0];
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [teamId, setTeamId] = useState(mine?.id ?? "");
  const [chosen, setLeadId] = useState<string | null>();
  const leadId = chosen === undefined ? me : chosen;
  const [targetDate, setTargetDate] = useState<string | null>(null);
  const ready = name.trim() !== "" && teamId !== "" && !create.pending;
  const send = async () => {
    if (!ready) return;
    const project = await create
      .run({ name: name.trim(), summary: summary.trim(), teamIds: [teamId], leadId, targetDate })
      .catch(() => null); // Said in the window.
    if (project) navigate(`/projects/${project.id}`);
  };
  return (
    <Dialog
      title="New project"
      className="tk-new"
      onClose={props.onClose}
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void send()}>
          Create
        </Button>
      }
    >
      <form
        className="tk-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input
          data-autofocus
          className="tk-new-t"
          aria-label="Name"
          placeholder="What will be achieved?"
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <input
          className="tk-new-d"
          aria-label="Summary"
          placeholder="Say it in one sentence"
          maxLength={255}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
        />
        <div className="fg-ap-chips">
          <SelectMenu
            label="Team"
            variant="chip"
            options={catalog.teams.map((t) => ({ value: t.id, label: t.name }))}
            value={teamId}
            onChange={(id) => id && setTeamId(id)}
          />
          <PersonPicker
            people={pickable(people)}
            {...(me ? { me } : {})}
            noneLabel="Nobody"
            value={leadId}
            onChange={setLeadId}
          />
          <DatePicker label="Target date" clearable value={targetDate} onChange={setTargetDate}>
            <Icon icon={Calendar01Icon} size={12} variant="mono" />
            {targetDate ? shortDay(targetDate) : <span className="fg-ap-none">Target date</span>}
          </DatePicker>
        </div>
        <button type="submit" hidden />
        {create.error ? <p className="fg-ws-error">{create.error.message}</p> : null}
      </form>
    </Dialog>
  );
}

function Line(props: { project: ProjectItem; progress: Progress | undefined }) {
  const { project } = props;
  const { completed = 0, total = 0 } = props.progress?.[project.id] ?? {};
  return (
    <ListRow
      title={project.name}
      href={`/projects/${project.id}`}
      onOpen={() => navigate(`/projects/${project.id}`)}
      start={<ProjectMark status={project.status} />}
    >
      <span className="tk-pm-h">
        <Health health={project.health} />
      </span>
      <span className="fg-mline tk-pm-n">
        <ProgressRing value={completed} max={Math.max(1, total)} size="sm" />
        {completed}/{total}
      </span>
      <span className="fg-mline tk-pm-d">
        {project.targetDate ? (
          <>
            <Icon icon={Calendar01Icon} size={12} variant="mono" />
            {shortDay(project.targetDate)}
          </>
        ) : null}
      </span>
      <Who id={project.leadId} size={20} />
    </ListRow>
  );
}

function Track(props: {
  project: ProjectItem;
  progress: Progress | undefined;
  all: readonly string[];
}) {
  const { project } = props;
  const { completed = 0, total = 0 } = props.progress?.[project.id] ?? {};
  const span = bar(project, props.all);
  const dates = [project.startDate, project.targetDate].map((d) => (d ? shortDay(d) : "no date"));
  return (
    <div className="fg-ap-row tk-tr" onClick={() => navigate(`/projects/${project.id}`)}>
      <span className="tk-row-name">
        <ProjectMark status={project.status} />
        <Link className="fg-ap-t" to={`/projects/${project.id}`}>
          {project.name}
        </Link>
      </span>
      <span className="tk-track">
        {span ? (
          <span
            className="tk-bar"
            data-health={project.health ?? undefined}
            title={`${dates[0]} to ${dates[1]}, ${completed} of ${total} done`}
            style={{ left: `${span.left}%`, width: `${span.width}%` }}
          >
            <i style={{ width: `${total ? (completed / total) * 100 : 0}%` }} />
          </span>
        ) : (
          <span className="fg-ap-none tk-undated">No dates yet</span>
        )}
      </span>
    </div>
  );
}

function Months({ all }: { all: readonly string[] }) {
  const each = all.slice(0, -1);
  // Past a year, a name every second or third month is enough.
  const step = Math.ceil(each.length / 12);
  return (
    <div className="tk-months" aria-hidden="true">
      <span />
      <div style={{ gridTemplateColumns: `repeat(${each.length}, 1fr)` }}>
        {each.map((day, i) => (
          <i key={day}>
            {i % step === 0
              ? new Date(day).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" })
              : ""}
          </i>
        ))}
      </div>
    </div>
  );
}

function Projects() {
  const catalog = useContext(CatalogContext);
  const [show, setShow] = useShow(["list", "timeline"]);
  const [creating, setCreating] = useState(false);
  const [shut, setShut] = useState<readonly string[]>([]);
  const found = useRead<typeof listProjects>("planning.projects", {});
  const goals = useRead<typeof listInitiatives>("planning.initiatives", {});
  const progress = useRead<typeof projectsProgress>(
    "issues.projectsProgress",
    {},
    { live: "issues" },
  ).data;
  const projects = found.data ?? [];
  const all = months(projects, today());
  const timeline = show === "timeline";
  const canAdd = catalog.teams.length > 0;
  return (
    <Frame
      people={projects.map((p) => p.leadId)}
      title={
        <>
          <b>Projects</b>
          <Pills
            label="Layout"
            value={show}
            onChange={setShow}
            options={[
              { value: "list", label: "List" },
              { value: "timeline", label: "Timeline" },
            ]}
          />
        </>
      }
      actions={
        canAdd ? (
          <BarButton
            primary
            icon={PlusIcon}
            label="New project"
            onClick={() => setCreating(true)}
          />
        ) : null
      }
    >
      {!found.data || !goals.data ? (
        <Loading error={found.error ?? goals.error} loading />
      ) : projects.length === 0 ? (
        <EmptyView
          scene="parts"
          title="No project yet"
          text="A project gathers issues that lead to one result."
          action={
            canAdd ? <Button onClick={() => setCreating(true)}>Create a project</Button> : null
          }
        />
      ) : (
        <div className="fg-ap-scroll">
          <div className={timeline ? "tk-time" : undefined}>
            {timeline ? <Months all={all} /> : null}
            {byGoal(projects, goals.data).map((part) => (
              <ListGroup
                key={part.id}
                label={part.label}
                count={part.projects.length}
                closed={shut.includes(part.id)}
                onToggle={() =>
                  setShut((ids) =>
                    ids.includes(part.id) ? ids.filter((i) => i !== part.id) : [...ids, part.id],
                  )
                }
              >
                {part.projects.map((p) =>
                  timeline ? (
                    <Track key={p.id} project={p} progress={progress} all={all} />
                  ) : (
                    <Line key={p.id} project={p} progress={progress} />
                  ),
                )}
              </ListGroup>
            ))}
            {timeline ? (
              <div className="tk-now" aria-hidden="true">
                <div>
                  <i style={{ left: `${place(today(), all)}%` }}>Today</i>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
      {creating ? <NewProject onClose={() => setCreating(false)} /> : null}
    </Frame>
  );
}

export const projectsPage = page(
  { name: "projects", path: "/projects", title: "Projects", access: "read" },
  inTasks(Projects),
);
