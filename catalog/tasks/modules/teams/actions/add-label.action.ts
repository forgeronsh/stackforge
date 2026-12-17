import { action, domainError, z } from "@stackforge/sdk";

import { Label, LabelFields } from "../domain/entities/label.entity.ts";

export const addLabel = action(
  {
    name: "teams.addLabel",
    description:
      "Create a label for one team (teamId) or for the whole app (no teamId, admins only). isGroup makes a group; parentId puts the label in a group, and an issue carries one label of a group at most.",
    access: "write",
    input: LabelFields.extend({
      teamId: z.string().nullable().default(null),
      description: LabelFields.shape.description.default(""),
      color: LabelFields.shape.color.default("#95a2b3"),
      isGroup: z.boolean().default(false),
      parentId: z.string().nullable().default(null),
    }),
    output: Label,
    cliArgs: ["name"],
  },
  async (input, { db, teams, labels, ids, authorize, person }) => {
    if (input.teamId === null) {
      if (!person.has("admin"))
        throw domainError("FORBIDDEN", "Labels of the whole app are for admins.");
    } else authorize("team.file", await teams.get(input.teamId));
    const same = await db
      .selectFrom("labels")
      .select("id")
      .where("teamId", input.teamId === null ? "is" : "=", input.teamId)
      .where("archivedAt", "is", null)
      .where((eb) => eb(eb.fn("lower", [eb.ref("name")]), "=", input.name.toLowerCase()))
      .executeTakeFirst();
    if (same !== undefined) {
      throw domainError("CONFLICT", `The label ${input.name} exists.`);
    }
    const label = Label.create({ ...input, id: ids.next("lb"), archivedAt: null });
    if (input.parentId !== null && !Label.fitsIn(label, await labels.get(input.parentId))) {
      throw domainError("CONFLICT", "A label goes into a group of its team or of the whole app.");
    }
    return labels.insert(label);
  },
);
