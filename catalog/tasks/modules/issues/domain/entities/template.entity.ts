import { entity, z } from "@stackforge/sdk";

import { Priority } from "../value-objects/priority.vo.ts";

/** A sub-issue a template or a recurring issue files with its parent. */
export const SubIssueDraft = z.object({
  title: z.string().trim().min(1).max(255),
  description: z.string().max(20_000).default(""),
  priority: Priority.default(0),
  assigneeId: z.string().nullable().default(null),
});

/** What a template or a recurring issue fills in when it files an issue. */
export const IssueDraftFields = z.object({
  title: z.string().trim().max(255).default(""),
  description: z.string().max(100_000).default(""),
  priority: Priority.default(0),
  estimate: z.int().min(0).max(64).nullable().default(null),
  assigneeId: z.string().nullable().default(null),
  labelIds: z.array(z.string()).max(30).default([]),
  projectId: z.string().nullable().default(null),
  /** Due this many days after the issue is filed; null: no due date. */
  dueInDays: z.int().min(0).max(365).nullable().default(null),
  subIssues: z.array(SubIssueDraft).max(20).default([]),
});

/** A template of issues: "Bug report", "New hire setup" with its sub-issues. */
const TemplateSchema = z.object({
  id: z.string(),
  /** Null: offered to every team. */
  teamId: z.string().nullable(),
  name: z.string().trim().min(1).max(80),
  fields: IssueDraftFields,
  archivedAt: z.date().nullable(),
});

export type TemplateRow = Readonly<z.output<typeof TemplateSchema>>;

export const Template = entity("Template", TemplateSchema, {
  /** The fields of the template under what the person typed: typed values win. */
  fill(template, typed: Record<string, unknown>): Record<string, unknown> {
    const { dueInDays: _due, subIssues: _subs, ...defaults } = template.fields;
    const given = Object.fromEntries(Object.entries(typed).filter(([, v]) => v !== undefined));
    const merged: Record<string, unknown> = { ...defaults, ...given };
    if (!merged.title) merged.title = template.name;
    return merged;
  },
});
