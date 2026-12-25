import { action, z } from "@stackforge/sdk";

import type { TeamRow } from "../../teams/index.ts";
import { View, ViewFields } from "../domain/entities/view.entity.ts";

export const saveView = action(
  {
    name: "views.save",
    description:
      "Create a view (no viewId) or change one: name, description, team (null for the whole app), shared (the team, or everyone, sees it), filter (conditions all met; 'any' adds groups of which one is met; 'me' is whoever looks), display (layout, grouping, order, completed issues, properties). archive: true archives it, false restores it.",
    access: "write",
    input: ViewFields.partial().extend({
      viewId: z.string().optional(),
      archive: z.boolean().optional(),
    }),
    output: View,
    cliArgs: ["name"],
  },
  async ({ viewId, archive, ...fields }, { views, ids, clock, person, authorize, modules }) => {
    if (fields.teamId) {
      const team: TeamRow = await (modules.teams as { team(id: string): Promise<TeamRow> }).team(
        fields.teamId,
      );
      authorize("team.read", team);
    }
    let view;
    if (viewId) {
      const before = await views.get(viewId);
      authorize("view.edit", before);
      view = View.edit(archive === false ? View.restore(before) : before, fields);
    } else {
      view = View.create({
        id: ids.next("vw"),
        ownerId: person.id,
        name: fields.name ?? "Untitled view",
        description: fields.description ?? "",
        teamId: fields.teamId ?? null,
        shared: fields.shared ?? false,
        filter: fields.filter ?? {},
        display: fields.display ?? {},
        archivedAt: null,
      });
    }
    if (archive) view = View.archive(view, clock.now());
    return views.save(view);
  },
);
