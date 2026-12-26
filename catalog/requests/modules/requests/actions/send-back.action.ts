import { action, domainError, z } from "@stackforge/sdk";

import { Request } from "../domain/entities/request.entity.ts";
import { runKey } from "../services/desk.service.ts";
import { approval } from "../workflows/approval.workflow.ts";

/** Not a tool of assistants: a person decides, on a page. */
export const sendBack = action(
  {
    name: "requests.sendBack",
    description:
      "Send a request that waits for the person back to who asked, with what to change. It comes back to them once it is changed.",
    access: "write",
    interfaces: ["web"],
    input: z.object({ id: z.string(), comment: z.string().trim().min(1).max(1000) }),
    output: z.object({ id: z.string() }),
  },
  async ({ id, comment }, { desk, person, workflows }) => {
    const row = await desk.readable(id);
    if (Request.turn(row, person.id)?.kind !== "approval")
      throw domainError("CONFLICT", "This request no longer waits for you.");
    await workflows.cancel(approval, { key: runKey(row) });
    const next = await desk.move(row, Request.sendBack(row, person.id));
    await desk.note(next, comment, "comment");
    const name = await desk.nameOf(person.id);
    await desk.tell([row.byId], next, `${name} asks for a change: ${row.title}`, comment);
    return { id };
  },
);
