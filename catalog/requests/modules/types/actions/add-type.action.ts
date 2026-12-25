import { action, z } from "@stackforge/sdk";

import {
  codeFor,
  RequestType,
  TypeFields,
  type RequestTypeRow,
} from "../domain/entities/request-type.entity.ts";

export const addType = action(
  {
    name: "types.add",
    description:
      "Add a request type from one that exists: its questions and its steps are copied. It stays closed until it is opened to everyone.",
    access: "admin",
    input: z.object({ name: TypeFields.shape.name, from: z.string() }),
    output: RequestType,
  },
  async ({ name, from }, { catalog, ids, person, request_types }) => {
    const all: RequestTypeRow[] = await catalog.all();
    const base: RequestTypeRow = await catalog.get(from);
    const code = codeFor(
      name,
      all.map((t) => t.code),
    );
    return request_types.insert(
      RequestType.copy(base, { id: ids.next("ty"), name, code, ownerId: person.id }),
    );
  },
);
