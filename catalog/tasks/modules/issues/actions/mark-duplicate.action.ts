import { action, domainError, z } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";
import { Relation } from "../domain/entities/relation.entity.ts";

export const markDuplicate = action(
  {
    name: "issues.markDuplicate",
    description:
      "Mark an issue as a duplicate of another: it goes to the Duplicate status, is linked to the original, and its subscribers follow the original.",
    access: "write",
    input: z.object({ issue: z.string(), of: z.string() }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, of }, { tracker, issues, relations, clock }) => {
    const { issue, team } = await tracker.writable(ref);
    const { issue: original } = await tracker.readable(of);
    if (original.id === issue.id)
      throw domainError("CONFLICT", "An issue does not duplicate itself.");
    if (original.duplicateOfId === issue.id)
      throw domainError("CONFLICT", `${original.key} is already a duplicate of ${issue.key}.`);
    const id = Relation.idOf(
      Relation.create({ id: "", kind: "duplicate", fromId: issue.id, toId: original.id }),
      "duplicate",
      issue.id,
      original.id,
    );
    if ((await relations.find(id)) === null) {
      await relations.insert(
        Relation.create({ id, kind: "duplicate", fromId: issue.id, toId: original.id }),
      );
    }
    let followed: IssueRow = original;
    for (const personId of issue.subscriberIds) followed = Issue.subscribe(followed, personId);
    if (followed !== original) await issues.update(followed);
    const next = Issue.create({
      ...Issue.setStatus(issue, await tracker.firstOf(team, "duplicate"), clock.now()),
      duplicateOfId: original.id,
    });
    return tracker.save(issue, next, "duplicate");
  },
);
