// The properties of an issue, each a picker that changes it in place. The panel, the page and the
// new issue window show the same ones: `wrap` says how one is laid out.
import {
  BoxIcon,
  Calendar01Icon,
  Flag01Icon,
  RepeatIcon,
  Tag01Icon,
  UserCircleIcon,
  type IconDefinition,
} from "@forgeron/icons";
import { StatusGlyph, type PriorityLevel } from "@stackforge/ui/glyphs";
import { Icon } from "@stackforge/ui/icon";
import { DatePicker } from "@stackforge/ui/overlays";
import {
  CyclePicker,
  LabelPicker,
  MilestonePicker,
  OptionPicker,
  PersonPicker,
  PriorityPicker,
  ProjectPicker,
} from "@stackforge/ui/pickers";
import { useLauncher } from "@stackforge/sdk/pages";
import { Fragment, useContext, type ReactNode } from "react";

import { ESTIMATE_POINTS, TSHIRT } from "../../modules/issues/domain/value-objects/estimate.vo.ts";
import type { projectProgress } from "../../modules/issues/queries/project-progress.query.ts";
import type { getProject, listCycles } from "../../modules/planning/index.ts";
import { CatalogContext, statusesOf } from "./catalog.ts";
import { dayIn, glyphOf, isClosed, nearDay, today } from "./model.ts";
import { PeopleContext, type People } from "./people.tsx";
import { useRead } from "./read.ts";
import type { Fielded, IssueChange } from "./use-tools.ts";

type Wrap = (label: string, field: ReactNode) => ReactNode;

interface FieldProps {
  issue: Fielded;
  set: (change: IssueChange) => void;
  wrap: Wrap;
}

/** The people as the pickers of the kit take them. */
export const pickable = (people: People) =>
  people.list.map((p) => ({ id: p.id, name: p.name, ...(p.avatar ? { src: p.avatar } : {}) }));

const none = (icon: IconDefinition, text: string) => (
  <span className="fg-ap-none fg-mline">
    <Icon icon={icon} size={12} variant="mono" />
    {text}
  </span>
);

/** The cycles an issue can go in: the current one, those ahead, and the one it is in. */
function CycleField({ issue, set, wrap }: FieldProps) {
  const cycles = useRead<typeof listCycles>("planning.cycles", { teamId: issue.teamId });
  const catalog = useContext(CatalogContext);
  const zone = catalog.teams.find((t) => t.id === issue.teamId)?.settings.timezone ?? "UTC";
  const now = new Date().toISOString();
  const open = (cycles.data?.cycles ?? []).filter((c) => c.endsAt > now || c.id === issue.cycleId);
  const chosen = open.find((c) => c.id === issue.cycleId);
  return wrap(
    "Cycle",
    <CyclePicker
      clearable
      value={issue.cycleId}
      onChange={(cycleId) => set({ cycleId })}
      cycles={open.map((c) => ({
        id: c.id,
        number: c.number,
        ...(c.name ? { name: c.name } : {}),
        start: dayIn(c.startsAt, zone),
        end: dayIn(Date.parse(c.endsAt) - 1, zone),
      }))}
    >
      {chosen ? (
        <>
          <Icon icon={RepeatIcon} size={12} variant="mono" />
          {chosen.name ?? `Cycle ${chosen.number}`}
        </>
      ) : (
        none(RepeatIcon, "Cycle")
      )}
    </CyclePicker>,
  );
}

/** The milestone, among those of the issue's project; nothing while the project has none. */
function MilestoneField({ issue, set, wrap, projectId }: FieldProps & { projectId: string }) {
  const project = useRead<typeof getProject>("planning.project", { projectId });
  const progress = useRead<typeof projectProgress>("issues.projectProgress", { projectId });
  const milestones = project.data?.milestones ?? [];
  if (milestones.length === 0) return null;
  return wrap(
    "Milestone",
    <MilestonePicker
      clearable
      value={issue.milestoneId}
      onChange={(milestoneId) => set({ milestoneId })}
      milestones={milestones.map((m) => ({
        id: m.id,
        name: m.name,
        progress: progress.data?.milestones[m.id]?.percent ?? 0,
        ...(m.targetDate ? { target: m.targetDate } : {}),
      }))}
    >
      {issue.milestoneId ? undefined : <span className="fg-ap-none">Milestone</span>}
    </MilestonePicker>,
  );
}

export function Fields({ issue, set, wrap }: FieldProps) {
  const catalog = useContext(CatalogContext);
  const people = useContext(PeopleContext);
  const me = useLauncher()?.person.id;
  const team = catalog.teams.find((t) => t.id === issue.teamId);
  const statuses = statusesOf(catalog, issue.teamId, issue.statusId);
  const labels = catalog.labels.filter((l) => l.teamId === null || l.teamId === issue.teamId);
  const projects = catalog.projects.filter(
    (p) => p.teamIds.includes(issue.teamId) || p.id === issue.projectId,
  );
  const project = projects.find((p) => p.id === issue.projectId);
  const scale = team?.settings.estimates.scale ?? "none";
  const points = [
    ...(team?.settings.estimates.allowZero ? [0] : []),
    ...(ESTIMATE_POINTS[scale] ?? []),
  ];
  const pointsName = (n: number) =>
    scale === "tshirt"
      ? (TSHIRT[ESTIMATE_POINTS.tshirt!.indexOf(n)] ?? "0")
      : `${n} ${n === 1 ? "point" : "points"}`;
  const due = issue.dueDate;
  const open = !isClosed(issue.family);
  return (
    <>
      {issue.family === "triage"
        ? null
        : wrap(
            "Status",
            <OptionPicker
              label="Status"
              numbered
              value={issue.statusId}
              onChange={(statusId) => set({ statusId })}
              options={statuses.map((s) => ({
                value: s.id,
                label: s.name,
                glyph: <StatusGlyph status={glyphOf(s.family, s.name)} size={12} />,
              }))}
            />,
          )}
      {wrap(
        "Priority",
        <PriorityPicker
          value={issue.priority as PriorityLevel}
          onChange={(priority) => set({ priority })}
        >
          {issue.priority ? undefined : none(Flag01Icon, "Priority")}
        </PriorityPicker>,
      )}
      {wrap(
        "Assignee",
        <PersonPicker
          people={pickable(people)}
          {...(me ? { me } : {})}
          noneLabel="Nobody"
          value={issue.assigneeId}
          onChange={(assigneeId) => set({ assigneeId })}
        >
          {issue.assigneeId ? undefined : none(UserCircleIcon, "Assign")}
        </PersonPicker>,
      )}
      {wrap(
        "Due",
        <DatePicker label="Due date" clearable value={due} onChange={(dueDate) => set({ dueDate })}>
          <Icon icon={Calendar01Icon} size={12} variant="mono" />
          <span
            className={
              !due
                ? "fg-ap-none"
                : open && due < today()
                  ? "fg-ap-late"
                  : open && due === today()
                    ? "fg-ap-soon"
                    : undefined
            }
          >
            {due ? nearDay(due) : "Due date"}
          </span>
        </DatePicker>,
      )}
      {labels.length > 0
        ? wrap(
            "Labels",
            <LabelPicker
              labels={labels.map((l) => ({ value: l.id, label: l.name, color: l.color }))}
              value={issue.labelIds}
              onChange={(labelIds) => set({ labelIds })}
            >
              {issue.labelIds.length ? undefined : none(Tag01Icon, "Label")}
            </LabelPicker>,
          )
        : null}
      {projects.length > 0
        ? wrap(
            "Project",
            <ProjectPicker
              clearable
              projects={projects.map((p) => ({ id: p.id, name: p.name }))}
              value={issue.projectId}
              // A milestone belongs to a project: leaving one leaves the other.
              onChange={(projectId) => set({ projectId, milestoneId: null })}
            >
              {project ? (
                <>
                  <Icon icon={BoxIcon} size={12} variant="mono" />
                  <span className="fg-selm-value">{project.name}</span>
                </>
              ) : (
                none(BoxIcon, "Project")
              )}
            </ProjectPicker>,
          )
        : null}
      {issue.projectId ? (
        <MilestoneField
          key={issue.projectId}
          projectId={issue.projectId}
          issue={issue}
          set={set}
          wrap={wrap}
        />
      ) : null}
      {team?.settings.cycles.enabled ? (
        <CycleField key={team.id} issue={issue} set={set} wrap={wrap} />
      ) : null}
      {points.length > 0
        ? wrap(
            "Estimate",
            <OptionPicker<number | null>
              label="Estimate"
              value={issue.estimate}
              onChange={(estimate) => set({ estimate })}
              options={[
                { value: null, label: "No estimate" },
                ...points.map((n) => ({ value: n, label: pointsName(n) })),
              ]}
            >
              {issue.estimate === null ? <span className="fg-ap-none">Estimate</span> : undefined}
            </OptionPicker>,
          )
        : null}
    </>
  );
}

/** The properties in a line of chips. */
export const chip: Wrap = (label, field) => (
  <span key={label} title={label}>
    {field}
  </span>
);

/** The properties in a column, each after its name. */
export const line: Wrap = (label, field) => (
  <Fragment key={label}>
    <dt>{label}</dt>
    <dd>{field}</dd>
  </Fragment>
);
