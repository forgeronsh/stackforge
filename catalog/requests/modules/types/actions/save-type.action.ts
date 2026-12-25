import { action, z } from "@stackforge/sdk";

import { RequestType, TypeFields } from "../domain/entities/request-type.entity.ts";

export const saveType = action(
  {
    name: "types.save",
    description:
      "Change a request type: its name, its owner, its questions, its steps of approval, what follows. Requests already sent keep the steps they were sent with.",
    access: "admin",
    input: z.object({ id: z.string(), ...TypeFields.partial().shape }),
    output: RequestType,
  },
  async ({ id, ...changes }, { catalog, request_types }) =>
    request_types.save(RequestType.edit(await catalog.get(id), changes)),
);
