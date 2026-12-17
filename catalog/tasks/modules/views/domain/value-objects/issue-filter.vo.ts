import { vo, z } from "@stackforge/sdk";

const Ids = z.array(z.string().min(1)).min(1).max(50);
const Families = z.enum([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);

/**
 * The conditions of a filter, all of which an issue meets. Inside one condition, any value
 * fits ("label is Bug or Printer"). Person ids may be "me" (whoever looks) and "none";
 * project, cycle and milestone ids may be "none"; a cycle may be "current".
 */
export const IssueConditions = z.object({
  teamIds: Ids.optional(),
  families: z.array(Families).min(1).optional(),
  statusIds: Ids.optional(),
  assigneeIds: Ids.optional(),
  creatorIds: Ids.optional(),
  subscriberId: z.string().min(1).optional(),
  labelIds: Ids.optional(),
  /** Every one of these labels, where labelIds asks for any of them. */
  allLabelIds: Ids.optional(),
  priorities: z.array(z.int().min(0).max(4)).min(1).optional(),
  projectIds: Ids.optional(),
  cycleIds: Ids.optional(),
  milestoneIds: Ids.optional(),
  parentId: z.string().optional(),
  topLevel: z.boolean().optional(),
  dueBefore: z.iso.date().optional(),
  dueAfter: z.iso.date().optional(),
  /** Issues not changed for this many days. */
  staleDays: z.int().min(1).max(3650).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export type IssueConditionsValue = z.output<typeof IssueConditions>;

/**
 * A filter of issues, as Linear's advanced filters: every condition at the top, and when
 * `any` is given, at least one of its groups as well ("mine, or urgent and unassigned").
 */
export const IssueFilter = vo(
  "IssueFilter",
  IssueConditions.extend({ any: z.array(IssueConditions).min(1).max(10).optional() }),
  {
    /** The filter seen by one person: "me" becomes their id. */
    resolve(
      filter,
      personId: string,
    ): z.output<typeof IssueConditions> & {
      any?: z.output<typeof IssueConditions>[];
    } {
      const swap = (c: z.output<typeof IssueConditions>) => {
        const me = (ids?: string[]) => ids?.map((id) => (id === "me" ? personId : id));
        return {
          ...c,
          ...(c.assigneeIds ? { assigneeIds: me(c.assigneeIds) } : {}),
          ...(c.creatorIds ? { creatorIds: me(c.creatorIds) } : {}),
          ...(c.subscriberId === "me" ? { subscriberId: personId } : {}),
        };
      };
      const { any, ...top } = filter;
      return { ...swap(top), ...(any ? { any: any.map(swap) } : {}) };
    },
    /** True when the filter asks for nothing: every issue fits. */
    isEmpty(filter): boolean {
      return Object.values(filter).every((v) => v === undefined);
    },
  },
);

export type IssueFilterValue = z.output<typeof IssueFilter>;

/** How a view shows its issues. */
export const ViewDisplay = vo(
  "ViewDisplay",
  z.object({
    layout: z.enum(["list", "board"]).default("list"),
    groupBy: z
      .enum(["none", "status", "assignee", "priority", "project", "cycle", "label", "team"])
      .default("status"),
    subGroupBy: z.enum(["none", "assignee", "priority", "project", "label"]).default("none"),
    orderBy: z.enum(["manual", "priority", "updated", "created", "due", "title"]).default("manual"),
    showCompleted: z.enum(["all", "week", "month", "none"]).default("week"),
    showSubIssues: z.boolean().default(true),
    properties: z
      .array(
        z.enum([
          "id",
          "status",
          "priority",
          "assignee",
          "labels",
          "project",
          "cycle",
          "due",
          "estimate",
          "created",
          "updated",
        ]),
      )
      .default(["id", "status", "priority", "assignee", "labels", "due"]),
  }),
);

export type ViewDisplayValue = z.output<typeof ViewDisplay>;
