import { action, domainError, z } from "@stackforge/sdk";

import { Label, LABEL_COLORS, type LabelRow } from "../domain/entities/label.entity.ts";

export const saveLabel = action(
  {
    name: "desk.saveLabel",
    description:
      "Add a label for tickets, or rename or recolour the one given by id. A new label without a color takes the least used one.",
    access: "write",
    input: z.object({
      id: z.string().optional(),
      name: Label.shape.name.optional(),
      color: Label.shape.color.optional(),
    }),
    output: Label,
    cliArgs: ["name"],
  },
  async ({ id, name, color }, { labels, ids }) => {
    const all: LabelRow[] = await labels.list();
    const known = id === undefined ? undefined : await labels.get(id);
    const wanted = name ?? known?.name;
    if (wanted === undefined) throw domainError("INVALID_INPUT", "Give the label a name.");
    if (all.some((l) => l.id !== id && Label.sameName(l, wanted)))
      throw domainError("CONFLICT", `There is already a label named ${wanted}.`);
    const times = (c: string) => all.filter((l) => l.color === c).length;
    // Gray says nothing: the other colors go first.
    const rarest = LABEL_COLORS.slice(1).reduce((a, b) => (times(b) < times(a) ? b : a));
    const next = Label.create({
      id: known?.id ?? ids.next("lb"),
      name: wanted,
      color: color ?? known?.color ?? rarest,
    });
    return known ? labels.update(next) : labels.insert(next);
  },
);
