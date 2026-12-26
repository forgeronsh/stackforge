// One project: what it is for, how it goes, its milestones and its issues.
import { ArchiveIcon, Megaphone01Icon, MoreHorizontalIcon, PlusIcon } from "@forgeron/icons";
import { ActionMenu } from "@stackforge/ui/action-menu";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { IconButton } from "@stackforge/ui/identity";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { Link, navigate, useAction, useParams } from "@stackforge/sdk/pages";
import { useContext, useState } from "react";
import { EditText } from "../../../../shared/ui/edit-text.tsx";
import { Row } from "../../../../shared/ui/issues.tsx";
import { MOST } from "../../../../shared/ui/listed.tsx";
import { ago, arrange, isClosed } from "../../../../shared/ui/model.ts";
import { PeopleContext, Who } from "../../../../shared/ui/people.tsx";
import { Health } from "../../../../shared/ui/project.tsx";
import {
  Day,
  NameIt,
  Properties,
  WriteUpdate,
  type Change,
  type Found,
} from "../../../../shared/ui/project-parts.tsx";
import { BarButton } from "../../../../shared/ui/patterns.tsx";
import { useRead } from "../../../../shared/ui/read.ts";
import { AddIssue, Frame, inTasks, Loading } from "../../../../shared/ui/shell.tsx";
import { useTools } from "../../../../shared/ui/use-tools.ts";
import type {
  addMilestone,
  editMilestone,
  getProject,
  updateProject,
} from "../../../planning/index.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";
import type { projectProgress } from "../../queries/project-progress.query.ts";

function OneProject({ found }: { found: Found }) {
  const { milestones, project, updates } = found;
  const people = useContext(PeopleContext);
  const tools = useTools();
  const update = useAction<typeof updateProject>("planning.updateProject").run;
  const add = useAction<typeof addMilestone>("planning.addMilestone").run;
  const edit = useAction<typeof editMilestone>("planning.editMilestone").run;
  const [open, setOpen] = useState<"update" | "milestone" | null>(null);
  const [past, setPast] = useState(false);
  const progress = useRead<typeof projectProgress>(
    "issues.projectProgress",
    { projectId: project.id },
    { live: "issues" },
  ).data;
  const issues = useRead<typeof listIssues>(
    "issues.list",
    { projectIds: [project.id], limit: MOST },
    { live: "issues" },
  ).data;
  // What is done comes last: the page tells what is left.
  const shown = arrange(tools.shown(issues ?? []), "priority").sort(
    (a, b) => Number(isClosed(a.family)) - Number(isClosed(b.family)),
  );
  const save = (change: Change) =>
    update({ projectId: project.id, ...change }).then(() => {}, tools.fail);
  const archive = () => {
    update({ projectId: project.id, archive: true }).then(() => {
      navigate("/projects");
      tools.say(`${project.name} archived`, () => {
        update({ projectId: project.id, archive: false }).catch(tools.fail);
      });
    }, tools.fail);
  };
  return (
    <Frame
      start={{ teamId: project.teamIds[0] ?? "", projectId: project.id }}
      people={[
        project.leadId,
        ...updates.map((u) => u.authorId),
        ...(issues ?? []).map((i) => i.assigneeId),
      ]}
      title={
        <>
          <Link to="/projects">Projects</Link>
          <b>{project.name}</b>
        </>
      }
      actions={
        <>
          <BarButton
            icon={Megaphone01Icon}
            label="Write an update"
            onClick={() => setOpen("update")}
          />
          <ActionMenu
            label="More"
            align="end"
            trigger={<IconButton icon={MoreHorizontalIcon} label="More" size="sm" />}
            items={[{ id: "archive", label: "Archive the project", icon: ArchiveIcon }]}
            onSelect={archive}
          />
          <AddIssue />
        </>
      }
    >
      <div className="fg-ap-page">
        <div className="fg-ap-d">
          <div className="fg-ap-d-col tk-wide">
            <div>
              <EditText
                single
                label="Name"
                className="fg-ap-title"
                maxLength={80}
                value={project.name}
                onSave={(name) => void save({ name: name.trim() })}
              />
              <EditText
                single
                label="Summary"
                className="fg-ap-desc"
                placeholder="Say in one sentence what it is for"
                maxLength={255}
                value={project.summary}
                onSave={(summary) => void save({ summary: summary.trim() })}
              />
            </div>
            {updates.length > 0 ? (
              <section className="fg-ap-act" aria-label="Updates">
                {updates.slice(0, past ? undefined : 1).map((u) => (
                  <div key={u.id} className="fg-ap-msg">
                    <Who id={u.authorId} size={20} />
                    <span className="fg-mline">
                      <b>{people.name(u.authorId)}</b>
                      <Health health={u.health} />
                      <time dateTime={u.at}>{ago(u.at)}</time>
                    </span>
                    <p className="tk-text">{u.body}</p>
                  </div>
                ))}
                {updates.length > 1 && !past ? (
                  <Button
                    className="tk-more-btn"
                    size="sm"
                    variant="ghost"
                    onClick={() => setPast(true)}
                  >
                    Earlier updates
                  </Button>
                ) : null}
              </section>
            ) : null}
            <section className="fg-ap-sec">
              <div className="fg-ap-sec-h">
                Milestones
                <span className="fg-ap-end">
                  <IconButton
                    icon={PlusIcon}
                    label="Add a milestone"
                    size="sm"
                    onClick={() => setOpen("milestone")}
                  />
                </span>
              </div>
              {milestones.map((m) => (
                <div key={m.id} className="fg-ap-row tk-ms">
                  <ProgressRing value={progress?.milestones[m.id]?.percent ?? 0} size="sm" />
                  <EditText
                    single
                    label="Name of the milestone"
                    className="tk-ms-t"
                    maxLength={80}
                    value={m.name}
                    onSave={(name) => {
                      edit({ milestoneId: m.id, name: name.trim() }).catch(tools.fail);
                    }}
                  />
                  <span className="fg-ap-pick">
                    <Day
                      label="Target date"
                      value={m.targetDate}
                      onChange={(targetDate) => {
                        edit({ milestoneId: m.id, targetDate }).catch(tools.fail);
                      }}
                    />
                  </span>
                </div>
              ))}
            </section>
            <section className="fg-ap-sec">
              <div className="fg-ap-sec-h">
                Issues<span className="tk-count">{issues?.length ?? ""}</span>
              </div>
              {shown.map((i) => (
                <Row
                  key={i.id}
                  issue={i}
                  show={["id", "due", "owner"]}
                  onOpen={() => navigate(`/issues/${i.key}`)}
                />
              ))}
              {issues?.length === 0 ? (
                <p className="fg-ap-none tk-text">No issue in this project yet.</p>
              ) : null}
            </section>
          </div>
        </div>
        <Properties project={project} done={progress} save={save} />
      </div>
      {open === "update" ? (
        <WriteUpdate
          projectId={project.id}
          health={project.health ?? "onTrack"}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open === "milestone" ? (
        <NameIt
          title="New milestone"
          placeholder="A stage of the project"
          onClose={() => setOpen(null)}
          onSave={(name) => add({ projectId: project.id, name })}
        />
      ) : null}
    </Frame>
  );
}

function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const found = useRead<typeof getProject>("planning.project", { projectId: id });
  if (found.data) return <OneProject key={id} found={found.data} />;
  return (
    <Frame title={<Link to="/projects">Projects</Link>}>
      {found.error ? (
        <EmptyView
          scene="lost"
          title="No such project"
          text={found.error.message}
          action={<Button onClick={() => navigate("/projects")}>See the projects</Button>}
        />
      ) : (
        <Loading loading />
      )}
    </Frame>
  );
}

export const projectPage = page(
  { name: "project", path: "/projects/:id", title: "Project", access: "read" },
  inTasks(ProjectPage),
);
