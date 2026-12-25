// Projects: each with its status, health, target date and how far its issues are; one opens on
// its issues.
import { Badge } from "@stackforge/ui/badge";
import { ProgressRing } from "@stackforge/ui/trame-marks";
import { page } from "@stackforge/sdk";
import { Link, useLocation, useQuery } from "@stackforge/sdk/pages";

import { Explorer } from "../../../../shared/ui/explorer.tsx";
import { Empty, Loading, Shell } from "../../../../shared/ui/shell.tsx";
import type { listProjects } from "../../../planning/index.ts";
import type { listIssues } from "../../queries/list-issues.query.ts";
import type { projectProgress } from "../../queries/project-progress.query.ts";

const HEALTH = { onTrack: "success", atRisk: "warning", offTrack: "danger" } as const;

function Progress(props: { projectId: string; name: string }) {
  const counts = useQuery<typeof projectProgress>("issues.projectProgress", {
    projectId: props.projectId,
  });
  const value = counts.data?.percent ?? 0;
  return <ProgressRing value={value} label={`${props.name}: ${value}%`} />;
}

function Projects() {
  const projects = useQuery<typeof listProjects>("planning.projects", {});
  const open = useLocation().search.get("project");
  const chosen = projects.data?.find((p) => p.id === open);
  const issues = useQuery<typeof listIssues>("issues.list", {
    projectIds: [open || "none"],
    limit: 500,
  });
  return (
    <Shell
      title={
        chosen ? (
          <>
            <Link to="/projects">Projects</Link>
            <span className="fg-faint">/</span>
            <b>{chosen.name}</b>
          </>
        ) : (
          <b>Projects</b>
        )
      }
      flush={Boolean(chosen)}
      people={issues.data?.map((i) => i.assigneeId) ?? []}
    >
      <Loading error={projects.error} loading={projects.loading && !projects.data} />
      {chosen ? (
        issues.data ? (
          <Explorer
            key={chosen.id}
            tabs
            issues={issues.data}
            empty={
              <Empty
                scene="parts"
                title="No issues in this project"
                description="Choose this project on an issue to gather it here."
              />
            }
          />
        ) : null
      ) : (
        <>
          {projects.data?.length === 0 ? (
            <Empty
              scene="parts"
              title="No projects yet"
              description="A project gathers issues of one or more teams toward a date."
            />
          ) : null}
          <div className="fg-ws-cards">
            {(projects.data ?? []).map((project) => (
              <Link key={project.id} to={`/projects?project=${project.id}`} className="fg-slab">
                <span className="fg-b-row">
                  <Progress projectId={project.id} name={project.name} />
                  <b>{project.name}</b>
                </span>
                <div className="fg-ws-line">
                  <Badge variant="outline">{project.status}</Badge>
                  {project.health ? (
                    <Badge tone={HEALTH[project.health as keyof typeof HEALTH] ?? "neutral"} dot>
                      {project.health}
                    </Badge>
                  ) : null}
                  {project.targetDate ? (
                    <span className="fg-faint">Target {project.targetDate}</span>
                  ) : null}
                </div>
                {project.summary ? <p className="fg-muted">{project.summary}</p> : null}
              </Link>
            ))}
          </div>
        </>
      )}
    </Shell>
  );
}

export const projectsPage = page(
  { name: "projects", path: "/projects", title: "Projects", access: "read" },
  Projects,
);
