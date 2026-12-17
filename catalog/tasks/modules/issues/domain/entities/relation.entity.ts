import { entity, z } from "@stackforge/sdk";

/** blocks: from blocks to. related: both ways. duplicate: from duplicates to. */
export const RelationKind = z.enum(["blocks", "related", "duplicate"]);

const RelationSchema = z.object({
  id: z.string(),
  kind: RelationKind,
  fromId: z.string(),
  toId: z.string(),
});

export type RelationRow = Readonly<z.output<typeof RelationSchema>>;

export const Relation = entity("Relation", RelationSchema, {
  /** The id of the relation between two issues: one per pair and kind, whichever way asked. */
  idOf(_relation, kind: z.output<typeof RelationKind>, fromId: string, toId: string): string {
    const [a, b] = kind === "related" ? [fromId, toId].sort() : [fromId, toId];
    return `${kind}:${a}:${b}`;
  },
  /** The relation as seen from one of its issues. */
  seenFrom(relation, issueId: string): { kind: string; otherId: string } {
    const out = relation.fromId === issueId;
    const other = out ? relation.toId : relation.fromId;
    if (relation.kind === "related") return { kind: "related", otherId: other };
    if (relation.kind === "blocks") return { kind: out ? "blocks" : "blockedBy", otherId: other };
    return { kind: out ? "duplicateOf" : "duplicatedBy", otherId: other };
  },
});
