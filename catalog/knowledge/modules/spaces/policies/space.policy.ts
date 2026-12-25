import { policy } from "@stackforge/sdk";

import type { SpaceRow } from "../domain/entities/space.entity.ts";

export const spacePolicy = policy("space", {
  /** Its name, its rules and who opens it. */
  manage: ({ person }, space: SpaceRow) => space.ownerId === person.id || person.has("admin"),
});
