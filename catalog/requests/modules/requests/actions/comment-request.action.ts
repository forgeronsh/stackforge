import { action, z } from "@stackforge/sdk";

export const commentRequest = action(
  {
    name: "requests.comment",
    description:
      "Write a comment on a request: a question to the person who asked, or their answer. The person who asked and those it waits for are told.",
    access: "write",
    input: z.object({ id: z.string(), text: z.string().trim().min(1).max(4000) }),
    output: z.object({ id: z.string() }),
  },
  async ({ id, text }, { desk, notes, person, realtime }) => {
    const row = await desk.readable(id);
    await desk.note(row, text, "comment");
    const talked = await notes.list({ where: { requestId: id, kind: "comment" }, limit: 200 });
    const to = [row.byId, ...row.waitingIds, ...talked.map((n: { byId: string }) => n.byId)];
    const name = await desk.nameOf(person.id);
    await desk.tell(
      to.filter((p) => p !== person.id),
      row,
      `${name} on ${row.title}`,
      text,
    );
    await realtime.publish("requests", "moved", {});
    return { id };
  },
);
