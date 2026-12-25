// What the list of projects and the page of one share: their health, their status, their fields.
import { Badge, type BadgeTone } from "@stackforge/ui/badge";
import { StatusGlyph, type StatusKind } from "@stackforge/ui/glyphs";
import type { ResultOf } from "@stackforge/sdk/pages";

import type { listProjects } from "../../modules/planning/index.ts";

export type ProjectItem = ResultOf<typeof listProjects>[number];
export type HealthName = NonNullable<ProjectItem["health"]>;

export const HEALTH: Record<HealthName, { label: string; tone: BadgeTone }> = {
  onTrack: { label: "On track", tone: "success" },
  atRisk: { label: "At risk", tone: "warning" },
  offTrack: { label: "Off track", tone: "danger" },
};

export function Health(props: { health: ProjectItem["health"] }) {
  if (!props.health) return <span className="fg-ap-none">No update</span>;
  const { label, tone } = HEALTH[props.health];
  return (
    <Badge variant="plain" tone={tone} dot>
      {label}
    </Badge>
  );
}

const GLYPHS: Record<ProjectItem["status"], StatusKind> = {
  backlog: "backlog",
  planned: "todo",
  started: "progress",
  paused: "review",
  completed: "done",
  canceled: "canceled",
};

export const PROJECT_STATUSES: { value: ProjectItem["status"]; label: string }[] = [
  { value: "backlog", label: "Backlog" },
  { value: "planned", label: "Planned" },
  { value: "started", label: "In progress" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Done" },
  { value: "canceled", label: "Canceled" },
];

export const ProjectMark = (props: { status: ProjectItem["status"] }) => (
  <StatusGlyph status={GLYPHS[props.status]} size={12} />
);
