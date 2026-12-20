import { StackforgeError } from "@stackforge/sdk";
import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { createNote } from "./create-note.action.ts";
import { sendToTasks } from "./send-to-tasks.action.ts";

/** Tasks as the bridge sees it: file-issue files OPS-n, and knows no other team. */
function tasks() {
  const filed: { input: unknown; person: string }[] = [];
  const providers = {
    "forgeron.tasks": {
      "file-issue": (input: unknown, person: string) => {
        const { team, title } = input as { team: string; title: string };
        if (team !== "OPS") throw new StackforgeError("NOT_FOUND", `No team ${team}.`);
        filed.push({ input, person });
        return { id: `is_${filed.length}`, key: `OPS-${filed.length}`, title };
      },
    },
  };
  return { filed, providers };
}

test("files the note in Tasks as the person, with a link back to the note", async () => {
  const { filed, providers } = tasks();
  const app = mount({ providers });
  const note = await app.run(createNote, { title: "Reorder labels", body: "Two rolls left." });
  expect(await app.run(sendToTasks, { noteId: note.id, team: "OPS" })).toEqual({
    key: "OPS-1",
    title: "Reorder labels",
  });
  expect(filed).toEqual([
    {
      person: "p_ada",
      input: {
        team: "OPS",
        title: "Reorder labels",
        description: "Two rolls left.",
        from: { label: "Notes", ref: note.id },
      },
    },
  ]);
});

test("Tasks' refusal comes back as is; a note the person cannot read is FORBIDDEN", async () => {
  const { filed, providers } = tasks();
  const app = mount({ providers });
  const note = await app.run(createNote, { title: "Mine", visibility: "private" });
  await expect(app.run(sendToTasks, { noteId: note.id, team: "SALES" })).rejects.toMatchObject({
    code: "NOT_FOUND",
    message: "No team SALES.",
  });
  await expect(
    app.as({ profile: "writer", id: "p_bob" }).run(sendToTasks, { noteId: note.id, team: "OPS" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(filed).toEqual([]);
});

test("without Tasks installed the call is unavailable", async () => {
  const app = mount();
  const note = await app.run(createNote, { title: "Plan" });
  await expect(app.run(sendToTasks, { noteId: note.id, team: "OPS" })).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
});
