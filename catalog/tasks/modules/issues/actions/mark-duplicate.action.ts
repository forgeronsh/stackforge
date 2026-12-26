import { action, domainError, z } from "@stackforge/sdk";

import { Issue, type IssueRow } from "../domain/entities/issue.entity.ts";
import { Relation } from "../domain/entities/relation.entity.ts";

export const markDuplicate = action(
  {
    name: "issues.markDuplicate",
    description:
      "Mark an issue as a duplicate of another: it goes to the Duplicate status, is linked to the original, and its subscribers follow the original. undo: true takes the mark away and puts it back in triage.",
    access: "write",
    input: z.object({ issue: z.string(), of: z.string(), undo: z.boolean().default(false) }),
    output: Issue,
    emits: ["issue.updated"],
  },
  async ({ issue: ref, of, undo }, { tracker, issues, relations, clock }) => {
    const { issue, team } = await tracker.writable(ref);
    const { issue: original } = await tracker.readable(of);
    if (original.id === issue.id)
      throw domainError("CONFLICT", "An issue does not duplicate itself.");
    if (undo) {
      if (issue.duplicateOfId !== original.id)
        throw domainError("CONFLICT", `${issue.key} is not a duplicate of ${original.key}.`);
      await relations.delete(`duplicate:${issue.id}:${original.id}`);
      const triage = await tracker.firstOf(team, "triage");
      return tracker.save(issue, Issue.setStatus(issue, triage, clock.now()));
    }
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
