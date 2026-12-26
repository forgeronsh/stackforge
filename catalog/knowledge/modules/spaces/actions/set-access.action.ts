import { action, z } from "@stackforge/sdk";

import { Access, RoleValue, Subject } from "../domain/entities/access.entity.ts";

export const setAccess = action(
  {
    name: "spaces.setAccess",
    description:
      "Say what everyone, a team (`team:<id>`) or a person does in a space: read, comment or edit. A null role closes it to them. For the owner of the space or an admin.",
    access: "write",
    input: z.object({ space: z.string(), subject: Subject, role: RoleValue.nullable() }),
    output: z.array(Access),
    emits: ["space.opened"],
  },
  async ({ space, subject, role }, { spaces, grants, authorize, ids, realtime, events }) => {
    authorize("space.manage", await spaces.get(space));
    const where = { spaceId: space, subject };
    const [line] = await grants.list({ where });
    if (role === null) {
      if (line) await grants.delete(line.id);
    } else if (line) await grants.patch(line.id, { role });
    else await grants.insert({ id: ids.next("ac"), spaceId: space, subject, role });
    events.emit("space.opened", { spaceId: space });
    await realtime.publish("pages", "changed");
    return grants.list({ where: { spaceId: space }, orderBy: { createdAt: "asc" } });
  },
);
