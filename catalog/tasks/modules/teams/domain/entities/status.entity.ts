import { domainError, entity, z } from "@stackforge/sdk";

import { Color } from "../value-objects/color.vo.ts";

/**
 * The families of statuses, in the order of the workflow. A team names and orders its statuses
 * inside a family, never the families: reports, cycles and SLAs read the family. Triage holds
 * what comes in, duplicate what was marked as one.
 */
export const StatusFamily = z.enum([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);
export type StatusFamilyValue = z.output<typeof StatusFamily>;

export const FAMILY_ORDER: readonly StatusFamilyValue[] = StatusFamily.options;

/** Families whose issues are finished: they leave cycles and count as closed. */
export const CLOSED_FAMILIES: readonly StatusFamilyValue[] = ["completed", "canceled", "duplicate"];

export const StatusFields = z.object({
  name: z.string().trim().min(1).max(40),
  color: Color,
  description: z.string().max(200),
});

const StatusSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  ...StatusFields.shape,
  family: StatusFamily,
  /** Order inside the family, from 0. */
  position: z.int().min(0),
});

export type StatusRow = Readonly<z.output<typeof StatusSchema>>;

const make = (values: z.input<typeof StatusSchema>): StatusRow =>
  Object.freeze(StatusSchema.parse(values));

/** The workflow a new team starts with, as Linear's. */
export const DEFAULT_WORKFLOW: readonly {
  name: string;
  family: StatusFamilyValue;
  color: string;
}[] = [
  { name: "Triage", family: "triage", color: "#e2701c" },
  { name: "Backlog", family: "backlog", color: "#95a2b3" },
  { name: "Todo", family: "unstarted", color: "#e2e2e2" },
  { name: "In progress", family: "started", color: "#f2c94c" },
  { name: "In review", family: "started", color: "#26b5ce" },
  { name: "Done", family: "completed", color: "#5e6ad2" },
  { name: "Canceled", family: "canceled", color: "#95a2b3" },
  { name: "Duplicate", family: "duplicate", color: "#95a2b3" },
];

export const Status = entity("Status", StatusSchema, {
  edit(status, changes: Partial<z.input<typeof StatusFields>>): StatusRow {
    if (status.family === "duplicate" && changes.name !== undefined && changes.name !== status.name)
      throw domainError("CONFLICT", "The duplicate status keeps its name.");
    return make({ ...status, ...changes });
  },
  isClosed(status): boolean {
    return CLOSED_FAMILIES.includes(status.family);
  },
  /** A status a new issue may start in by default. */
  canBeDefault(status): boolean {
    return status.family === "backlog" || status.family === "unstarted";
  },
  /** The statuses in workflow order: family first, then position. */
  sort(_status, statuses: readonly StatusRow[]): StatusRow[] {
    return [...statuses].sort(
      (a, b) =>
        FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family) ||
        a.position - b.position ||
        a.id.localeCompare(b.id),
    );
  },
});
