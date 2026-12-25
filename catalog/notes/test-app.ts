// The app mounted in memory for the tests: every declaration of the notes module, on HostFake.
import { testApp, type TestAppOptions } from "@stackforge/sdk/testing";

import notesApp from "./app.ts";
import { fileIssue } from "./bridges/tasks.consume.ts";
import { createNote } from "./modules/notes/actions/create-note.action.ts";
import { deleteNote } from "./modules/notes/actions/delete-note.action.ts";
import { editNote } from "./modules/notes/actions/edit-note.action.ts";
import { pinNote } from "./modules/notes/actions/pin-note.action.ts";
import { sendToTasks } from "./modules/notes/actions/send-to-tasks.action.ts";
import { restoreNote } from "./modules/notes/actions/restore-note.action.ts";
import { trashNote } from "./modules/notes/actions/trash-note.action.ts";
import { notes } from "./modules/notes/data/tables/notes.table.ts";
import { noteCreated } from "./modules/notes/events/note-created.event.ts";
import { noteTrashed } from "./modules/notes/events/note-trashed.event.ts";
import { emptyTrash } from "./modules/notes/triggers/empty-trash.trigger.ts";
import { notePolicy } from "./modules/notes/policies/note.policy.ts";
import { getNote } from "./modules/notes/queries/get-note.query.ts";
import { listNotes } from "./modules/notes/queries/list-notes.query.ts";
import { listTags } from "./modules/notes/queries/list-tags.query.ts";

const definitions = [
  fileIssue,
  notes,
  notePolicy,
  noteCreated,
  noteTrashed,
  createNote,
  editNote,
  pinNote,
  trashNote,
  restoreNote,
  sendToTasks,
  deleteNote,
  getNote,
  listNotes,
  listTags,
  emptyTrash,
];

/** Ada writes by default (profile writer); `.as({ profile, id })` switches person. */
export const mount = (options: Pick<TestAppOptions, "providers"> = {}) =>
  testApp({ app: notesApp, definitions, ...options }).as({ profile: "writer", id: "p_ada" });
