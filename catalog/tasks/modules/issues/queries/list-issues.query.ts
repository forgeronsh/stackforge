import { query, z } from "@stackforge/sdk";

import { Family, Issue } from "../domain/entities/issue.entity.ts";

/** "me" stands for the person asking, "none" for no assignee. */
const Who = z.string().min(1);

export const listIssues = query(
  {
    name: "issues.list",
    description:
      "List the issues the person can read, in the manual order by default. Filter by team, status family or status, assignee ('me', 'none' or ids), creator, subscriber, label, priority, parent (topLevel keeps issues without parent), due date and words of the title or description; archived: true or trashed: true lists those instead.",
    access: "read",
    input: z.object({
      teamId: z.string().optional(),
      families: z.array(Family).optional(),
      statusIds: z.array(z.string()).optional(),
      assigneeIds: z.array(Who).optional(),
      creatorId: Who.optional(),
      subscriberId: Who.optional(),
      labelIds: z.array(z.string()).optional(),
      priorities: z.array(z.int().min(0).max(4)).optional(),
      parentId: z.string().optional(),
      topLevel: z.boolean().default(false),
      dueBefore: z.iso.date().optional(),
      search: z.string().trim().min(1).max(100).optional(),
      archived: z.boolean().default(false),
      trashed: z.boolean().default(false),
      orderBy: z
        .enum(["manual", "priority", "updated", "created", "due", "title"])
        .default("manual"),
      limit: z.int().min(1).max(500).default(100),
    }),
    output: z.array(Issue),
  },
  async (input, { db, tracker, person }) => {
    const me = (who: string) => (who === "me" ? person.id : who);
    const teams = (await tracker.readableTeamIds()) as string[];
    const allowed = input.teamId === undefined ? teams : teams.filter((t) => t === input.teamId);
    if (allowed.length === 0) return [];
    let q = db
      .selectFrom("issues")
      .selectAll()
      .where("teamId", "in", allowed)
      .where("trashedAt", input.trashed ? "is not" : "is", null);
    if (!input.trashed) q = q.where("archivedAt", input.archived ? "is not" : "is", null);
    if (input.families?.length) q = q.where("family", "in", input.families);
    if (input.statusIds?.length) q = q.where("statusId", "in", input.statusIds);
    if (input.assigneeIds?.length) {
      const ids = input.assigneeIds.filter((w) => w !== "none").map(me);
      const none = input.assigneeIds.includes("none");
      q = q.where((eb: any) =>
        eb.or([
          ...(ids.length ? [eb("assigneeId", "in", ids)] : []),
          ...(none ? [eb("assigneeId", "is", null)] : []),
        ]),
      );
    }
    if (input.creatorId) q = q.where("creatorId", "=", me(input.creatorId));
    // Ids are generated words ([a-z0-9_]), so the quoted id is enough inside the JSON array.
    if (input.subscriberId) q = q.where("subscriberIds", "like", `%"${me(input.subscriberId)}"%`);
    if (input.labelIds?.length) {
      const labels = input.labelIds;
      q = q.where((eb: any) => eb.or(labels.map((id) => eb("labelIds", "like", `%"${id}"%`))));
    }
    if (input.priorities?.length) q = q.where("priority", "in", input.priorities);
    if (input.parentId) q = q.where("parentId", "=", input.parentId);
    if (input.topLevel) q = q.where("parentId", "is", null);
    if (input.dueBefore) q = q.where("dueDate", "<=", input.dueBefore);
    if (input.search) {
      const words = input.search.toLowerCase();
      q = q.where((eb: any) => {
        const has = (column: string) =>
          eb(eb.fn("instr", [eb.fn("lower", [eb.ref(column)]), eb.val(words)]), ">", 0);
        return eb.or([has("title"), has("description"), eb("key", "=", words.toUpperCase())]);
      });
    }
    switch (input.orderBy) {
      case "priority":
        // Urgent (1) first, no priority (0) last.
        q = q.orderBy((eb: any) =>
          eb.case().when("priority", "=", 0).then(5).else(eb.ref("priority")).end(),
        );
        break;
      case "updated":
        q = q.orderBy("updatedAt", "desc");
        break;
      case "created":
        q = q.orderBy("createdAt", "desc");
        break;
      case "due":
        q = q
          .orderBy((eb: any) => eb.case().when("dueDate", "is", null).then(1).else(0).end())
          .orderBy("dueDate");
        break;
      case "title":
        q = q.orderBy("title");
        break;
      default:
        break;
    }
    return q.orderBy("sortOrder").orderBy("id").limit(input.limit).execute();
  },
);
