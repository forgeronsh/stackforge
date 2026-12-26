import { policy } from "@stackforge/sdk";

import type { RequestRow } from "../domain/entities/request.entity.ts";

type Sight = Pick<RequestRow, "byId" | "askedIds" | "ownerId" | "status">;

export const requestPolicy = policy("request", {
  /**
   * The person who asked, those it was sent to, the owner of its type and the admins. A draft is
   * seen by its author alone.
   */
  read: ({ person }, request: Sight) =>
    request.byId === person.id ||
    (request.status !== "draft" &&
      (request.askedIds.includes(person.id) ||
        request.ownerId === person.id ||
        person.has("admin"))),
  /** Change it, send it, withdraw it, remind: the person who asked. */
  own: ({ person }, request: Sight) => request.byId === person.id,
});
