// Projects: each with its status, health, target date and how far its issues are; one opens on
// its issues.
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ProgressRing,
} from "@forgeron/ui";
import { page } from "@stackforge/sdk";
import { Link, useLocation, useQuery } from "@stackforge/sdk/pages";

import { IssueGroups } from "../../../../shared/ui/issues.tsx";
import { Loading, Shell } from "../../../../shared/ui/shell.tsx";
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
            <Link to="/projects">Projects</Link> / {chosen.name}
          </>
        ) : (
          "Projects"
        )
      }
    >
      <Loading error={projects.error} loading={projects.loading && !projects.data} />
      {chosen ? (
        issues.data ? (
          <IssueGroups issues={issues.data} />
        ) : null
      ) : (
        <>
          {projects.data?.length === 0 ? (
            <div className="tk-pad">
              <EmptyState
                variant="hatch"
                title="No projects yet"
                description="A project gathers issues of one or more teams toward a date."
              />
            </div>
          ) : null}
          <div className="tk-cards">
            {(projects.data ?? []).map((project) => (
              <Link key={project.id} to={`/projects?project=${project.id}`} className="tk-plain">
                <Card size="sm">
                  <CardHeader>
                    <CardTitle>
                      <Progress projectId={project.id} name={project.name} /> {project.name}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="tk-meta">
                      <Badge>{project.status}</Badge>
                      {project.health ? (
                        <Badge
                          tone={HEALTH[project.health as keyof typeof HEALTH] ?? "neutral"}
                          dot
                        >
                          {project.health}
                        </Badge>
                      ) : null}
                      {project.targetDate ? <span>Target {project.targetDate}</span> : null}
                    </div>
                    {project.summary ? <p className="tk-desc">{project.summary}</p> : null}
                  </CardContent>
                </Card>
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
