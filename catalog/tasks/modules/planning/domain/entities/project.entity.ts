import { domainError, entity, z } from "@stackforge/sdk";

export const ProjectStatus = z.enum([
  "backlog",
  "planned",
  "started",
  "paused",
  "completed",
  "canceled",
]);
export const Health = z.enum(["onTrack", "atRisk", "offTrack"]);

export const ProjectFields = z.object({
  name: z.string().trim().min(1).max(80),
  summary: z.string().max(255),
  description: z.string().max(100_000),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  /** Teams whose issues the project gathers; at least one. */
  teamIds: z.array(z.string()).min(1).max(20),
  leadId: z.string().nullable(),
  memberIds: z.array(z.string()).max(200),
  priority: z.int().min(0).max(4),
  /** Calendar days, `2027-03-31`. */
  startDate: z.iso.date().nullable(),
  targetDate: z.iso.date().nullable(),
});

const ProjectSchema = z.object({
  id: z.string(),
  ...ProjectFields.shape,
  status: ProjectStatus,
  /** The health of the last update, null before the first. */
  health: Health.nullable(),
  initiativeIds: z.array(z.string()),
  startedAt: z.date().nullable(),
  completedAt: z.date().nullable(),
  canceledAt: z.date().nullable(),
  archivedAt: z.date().nullable(),
});

export type ProjectRow = Readonly<z.output<typeof ProjectSchema>>;

const make = (values: z.input<typeof ProjectSchema>): ProjectRow => {
  const project = ProjectSchema.parse(values);
  if (project.startDate && project.targetDate && project.startDate > project.targetDate)
    throw domainError("INVALID_INPUT", "A project ends after it starts.");
  return Object.freeze({
    ...project,
    teamIds: [...new Set(project.teamIds)],
    memberIds: [...new Set(project.memberIds)],
  });
};

export const Project = entity("Project", ProjectSchema, {
  edit(project, changes: Partial<z.input<typeof ProjectFields>>): ProjectRow {
    if (project.archivedAt)
      throw domainError("CONFLICT", "Restore the project before changing it.");
    return make({ ...project, ...changes });
  },
  setStatus(project, status: z.output<typeof ProjectStatus>, now: Date): ProjectRow {
    if (status === project.status) return project;
    return make({
      ...project,
      status,
      startedAt: status === "started" ? (project.startedAt ?? now) : project.startedAt,
      completedAt: status === "completed" ? now : null,
      canceledAt: status === "canceled" ? now : null,
    });
  },
  /** Puts the project under these initiatives, and no other. */
  gatherUnder(project, initiativeIds: readonly string[]): ProjectRow {
    if (project.archivedAt)
      throw domainError("CONFLICT", "Restore the project before changing it.");
    return make({ ...project, initiativeIds: [...new Set(initiativeIds)] });
  },
  includesTeam(project, teamId: string): boolean {
    return project.teamIds.includes(teamId);
  },
  archive(project, now: Date): ProjectRow {
    return project.archivedAt ? project : make({ ...project, archivedAt: now });
  },
  restore(project): ProjectRow {
    return make({ ...project, archivedAt: null });
  },
});
