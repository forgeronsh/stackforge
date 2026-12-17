import { query, z } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";
import { Relation, type RelationRow } from "../domain/entities/relation.entity.ts";

const Linked = z.object({
  kind: z.enum(["blocks", "blockedBy", "related", "duplicateOf", "duplicatedBy"]),
  issue: Issue,
});

export const getIssue = query(
  {
    name: "issues.get",
    description:
      "One issue by id or key (OPS-142, or a key it held before), with its parent, its sub-issues and the issues it is linked to.",
    access: "read",
    input: z.object({ issue: z.string() }),
    output: z.object({
      issue: Issue,
      parent: Issue.nullable(),
      children: z.array(Issue),
      relations: z.array(Linked),
    }),
  },
  async ({ issue: ref }, { tracker, issues, relations }) => {
    const { issue } = await tracker.readable(ref);
    const readable = new Set<string>(await tracker.readableTeamIds());
    const visible = (i: IssueRow | null) =>
      i !== null && i.trashedAt === null && readable.has(i.teamId) ? i : null;
    const parent = issue.parentId ? visible(await issues.find(issue.parentId)) : null;
    const children = (await issues.list({ where: { parentId: issue.id } }))
      .filter((i: IssueRow) => visible(i) !== null)
      .sort((a: IssueRow, b: IssueRow) => a.sortOrder - b.sortOrder);
    const links: RelationRow[] = [
      ...(await relations.list({ where: { fromId: issue.id } })),
      ...(await relations.list({ where: { toId: issue.id } })),
    ];
    const linked = [];
    for (const link of links) {
      const { kind, otherId } = Relation.seenFrom(link, issue.id);
      const other = visible(await issues.find(otherId));
      if (other) linked.push({ kind, issue: other });
    }
    return { issue, parent, children, relations: linked };
  },
);
