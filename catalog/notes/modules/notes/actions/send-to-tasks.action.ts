import { action, z } from "@stackforge/sdk";

import { fileIssue } from "../../../bridges/tasks.consume.ts";

export const sendToTasks = action(
  {
    name: "notes.toTask",
    description:
      "Turn a note into an issue in a team of Tasks (given by its key, OPS): the note's title becomes the issue's title and its text the description. It files with the person's own rights in Tasks. Returns the issue's key.",
    access: "write",
    input: z.object({ noteId: z.string(), team: z.string().min(1).max(10) }),
    output: z.object({ key: z.string(), title: z.string() }),
  },
  async ({ noteId, team }, { notes, authorize, bridges }) => {
    const note = await notes.get(noteId);
    authorize("note.read", note);
    const issue = await bridges.call(fileIssue, {
      team,
      title: note.title,
      ...(note.body ? { description: note.body } : {}),
      from: { label: "Notes", ref: note.id },
    });
    return { key: issue.key, title: issue.title };
  },
);
