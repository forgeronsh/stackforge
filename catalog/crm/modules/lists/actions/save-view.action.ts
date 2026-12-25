import { action, domainError, z } from "@stackforge/sdk";

import { SavedView } from "../domain/entities/saved-view.entity.ts";

const { page, name, filters, layout, shared } = SavedView.shape;

export const saveView = action(
  {
    name: "lists.saveView",
    description:
      "Keep the filters of the deals, the companies or the people as a view under a name, for yourself or for everyone (shared). With a viewId, change a view of yours.",
    access: "write",
    input: z.object({
      viewId: z.string().optional(),
      page,
      name,
      filters,
      layout: layout.default("table"),
      shared: shared.default(false),
    }),
    output: SavedView,
  },
  async ({ viewId, ...input }, { views, ids, person, realtime }) => {
    const old = viewId === undefined ? null : await views.get(viewId);
    if (old !== null && old.ownerId !== person.id && !person.has("manage"))
      throw domainError("FORBIDDEN", "This view is someone else's.");
    await realtime.publish("crm", "changed");
    return views.save(
      SavedView.create({
        ...input,
        id: old?.id ?? ids.next("vw"),
        ownerId: old?.ownerId ?? person.id,
      }),
    );
  },
);
