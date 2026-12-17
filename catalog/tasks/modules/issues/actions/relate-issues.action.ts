import { action, domainError, z } from "@stackforge/sdk";

import { Relation } from "../domain/entities/relation.entity.ts";

export const relateIssues = action(
  {
    name: "issues.relate",
    description:
      "Link two issues: blocks (this one blocks the other), blockedBy, or related. Asking twice changes nothing; remove: true takes the link away.",
    access: "write",
    input: z.object({
      issue: z.string(),
      kind: z.enum(["blocks", "blockedBy", "related"]),
      other: z.string(),
      remove: z.boolean().default(false),
    }),
    output: z.object({ kind: z.string(), otherId: z.string(), removed: z.boolean() }),
  },
  async ({ issue: ref, kind, other: otherRef, remove }, { tracker, relations }) => {
    const { issue } = await tracker.writable(ref);
    const { issue: other } = await tracker.readable(otherRef);
    if (other.id === issue.id) throw domainError("CONFLICT", "An issue is not linked to itself.");
    const [fromId, toId] = kind === "blockedBy" ? [other.id, issue.id] : [issue.id, other.id];
    const stored = kind === "related" ? "related" : "blocks";
    const id = Relation.idOf(
      Relation.create({ id: "", kind: stored, fromId, toId }),
      stored,
      fromId,
      toId,
    );
    const exists = (await relations.find(id)) !== null;
    if (remove) {
      if (exists) {
        await relations.delete(id);
        await tracker.record(issue.id, "unrelated", [{ field: kind, from: other.key, to: null }]);
      }
      return { kind, otherId: other.id, removed: exists };
    }
    if (!exists) {
      await relations.insert(Relation.create({ id, kind: stored, fromId, toId }));
      await tracker.record(issue.id, "related", [{ field: kind, from: null, to: other.key }]);
    }
    return { kind, otherId: other.id, removed: false };
  },
);
