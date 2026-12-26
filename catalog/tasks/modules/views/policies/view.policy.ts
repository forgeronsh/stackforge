import { policy } from "@stackforge/sdk";

import type { ViewRow } from "../domain/entities/view.entity.ts";

/** Its owner changes a view; an admin also changes the shared ones. */
export const viewPolicy = policy("view", {
  edit: ({ caller }, view: ViewRow) =>
    view.ownerId === caller.id || (view.shared && caller.has("admin")),
});
