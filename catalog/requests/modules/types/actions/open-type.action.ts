import { action, z } from "@stackforge/sdk";

import { RequestType } from "../domain/entities/request-type.entity.ts";

export const openType = action(
  {
    name: "types.open",
    description:
      "Open a request type to everyone, or close it. Requests already sent go on when it closes.",
    access: "admin",
    input: z.object({ id: z.string(), live: z.boolean() }),
    output: RequestType,
  },
  async ({ id, live }, { catalog, request_types }) =>
    request_types.save({ ...(await catalog.get(id)), live }),
);
