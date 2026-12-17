import { domainError, entity, z } from "@stackforge/sdk";

import { Color } from "../value-objects/color.vo.ts";
import { TeamKey } from "../value-objects/team-key.vo.ts";

/** Points a team estimates with, as Linear offers them; `none` turns estimates off. */
export const EstimateScale = z.enum(["none", "exponential", "fibonacci", "linear", "tshirt"]);

/**
 * A service level: issues of this priority (and label, when given) are resolved within so many
 * hours of calendar time, or so many business days (Monday to Friday) in the team's time zone.
 */
export const SlaRule = z
  .object({
    priority: z.int().min(1).max(4),
    labelId: z.string().nullable().default(null),
    hours: z
      .int()
      .min(1)
      .max(24 * 90)
      .nullable()
      .default(null),
    businessDays: z.int().min(1).max(60).nullable().default(null),
  })
  .refine((r) => (r.hours === null) !== (r.businessDays === null), {
    message: "An SLA rule counts hours or business days, one of the two.",
  });
export type SlaRuleValue = z.output<typeof SlaRule>;

/**
 * How a team works. Kept as one JSON column: a setting added later comes with its default, so
 * the rows written before still read, and no migration rewrites the table.
 */
export const TeamSettings = z.object({
  /** The time zone the cycles start in and the SLAs count business days in. */
  timezone: z.string().min(1).default("Europe/Paris"),
  triage: z.object({ enabled: z.boolean().default(true) }).prefault({}),
  cycles: z
    .object({
      enabled: z.boolean().default(false),
      /** Length of a cycle, 1 to 8 weeks. */
      weeks: z.int().min(1).max(8).default(2),
      /** Day a cycle starts on, 1 Monday to 7 Sunday. */
      startDay: z.int().min(1).max(7).default(1),
      /** Weeks of rest after each cycle; no issue goes into a cooldown. */
      cooldownWeeks: z.int().min(0).max(2).default(0),
      /** Cycles planned ahead, 1 to 15. */
      upcoming: z.int().min(1).max(15).default(3),
      /** An issue started or done without a cycle joins the current one. */
      autoAdd: z.boolean().default(true),
    })
    .prefault({}),
  estimates: z
    .object({ scale: EstimateScale.default("fibonacci"), allowZero: z.boolean().default(false) })
    .prefault({}),
  /** Service levels, as Linear sets them by default: urgent within 24 hours, high within a week. */
  sla: z
    .object({
      enabled: z.boolean().default(false),
      rules: z
        .array(SlaRule)
        .max(20)
        .default([
          { priority: 1, labelId: null, hours: 24, businessDays: null },
          { priority: 2, labelId: null, hours: 168, businessDays: null },
        ]),
    })
    .prefault({}),
  /** Closes the issues nobody updated for this many months, into a canceled status; null: never. */
  autoCloseMonths: z.int().min(1).max(12).nullable().default(null),
  /** Archives the done and canceled issues after this many months. */
  autoArchiveMonths: z.int().min(1).max(12).default(6),
});
export type TeamSettingsValue = z.output<typeof TeamSettings>;

export const TeamFields = z.object({
  key: TeamKey,
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500),
  color: Color,
  /** A private team is seen by its members and the app's admins only. */
  private: z.boolean(),
});

const TeamSchema = z.object({
  id: z.string(),
  ...TeamFields.shape,
  /** People of the team; a lead manages the team's workflow and settings. */
  memberIds: z.array(z.string()),
  leadId: z.string().nullable(),
  /** The status a new issue gets when none is given: a backlog or unstarted one. */
  defaultStatusId: z.string(),
  settings: TeamSettings,
  archivedAt: z.date().nullable(),
});

export type TeamRow = Readonly<z.output<typeof TeamSchema>>;
export type TeamChanges = Partial<z.input<typeof TeamFields>> & {
  leadId?: string | null;
  settings?: Partial<z.input<typeof TeamSettings>>;
};

const make = (values: z.input<typeof TeamSchema>): TeamRow =>
  Object.freeze(TeamSchema.parse(values));

export const Team = entity("Team", TeamSchema, {
  /** The team with new fields; settings merge with the current ones, one group at a time. */
  edit(team, changes: TeamChanges): TeamRow {
    if (team.archivedAt) throw domainError("CONFLICT", "Restore the team before changing it.");
    const { settings, ...fields } = changes;
    const merged = { ...team.settings };
    for (const [name, value] of Object.entries(settings ?? {})) {
      const current = merged[name as keyof TeamSettingsValue];
      (merged as Record<string, unknown>)[name] =
        value !== null && typeof value === "object" && typeof current === "object" && current
          ? { ...current, ...value }
          : value;
    }
    const next = make({ ...team, ...fields, settings: merged });
    if (next.leadId !== null && !next.memberIds.includes(next.leadId)) {
      throw domainError("CONFLICT", "The lead of a team is one of its members.");
    }
    return next;
  },
  isMember(team, personId: string): boolean {
    return team.memberIds.includes(personId);
  },
  /** With the person in it; joining twice changes nothing. */
  join(team, personId: string): TeamRow {
    if (team.memberIds.includes(personId)) return team;
    return make({ ...team, memberIds: [...team.memberIds, personId] });
  },
  /** Without the person; the lead who leaves stops being lead. */
  leave(team, personId: string): TeamRow {
    return make({
      ...team,
      memberIds: team.memberIds.filter((id) => id !== personId),
      leadId: team.leadId === personId ? null : team.leadId,
    });
  },
  archive(team, now: Date): TeamRow {
    return team.archivedAt ? team : make({ ...team, archivedAt: now });
  },
  restore(team): TeamRow {
    return make({ ...team, archivedAt: null });
  },
});
