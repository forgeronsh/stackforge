import { action, domainError, z } from "@stackforge/sdk";

import { Label, LabelFields } from "../domain/entities/label.entity.ts";

export const editLabel = action(
  {
    name: "teams.editLabel",
    description:
      "Rename a label, change its colour or description, or archive it (archived: true): an archived label stays on its issues but is no longer offered.",
    access: "write",
    input: LabelFields.partial().extend({ labelId: z.string(), archived: z.boolean().optional() }),
    output: Label,
  },
  async ({ labelId, archived, ...changes }, { teams, labels, authorize, person, clock }) => {
    let label = await labels.get(labelId);
    if (label.teamId === null) {
      if (!person.has("admin"))
        throw domainError("FORBIDDEN", "Labels of the whole app are for admins.");
    } else authorize("team.file", await teams.get(label.teamId));
    if (archived === false) label = Label.restore(label);
    if (Object.keys(changes).length > 0) label = Label.edit(label, changes);
    if (archived === true) label = Label.archive(label, clock.now());
    return labels.update(label);
  },
);
