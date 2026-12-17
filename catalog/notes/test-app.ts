// The app mounted in memory for the tests: every declaration of the notes module, on HostFake.
import { testApp } from "@stackforge/sdk/testing";

import notesApp from "./app.ts";
import { createNote } from "./modules/notes/actions/create-note.action.ts";
import { deleteNote } from "./modules/notes/actions/delete-note.action.ts";
import { editNote } from "./modules/notes/actions/edit-note.action.ts";
import { pinNote } from "./modules/notes/actions/pin-note.action.ts";
import { restoreNote } from "./modules/notes/actions/restore-note.action.ts";
import { trashNote } from "./modules/notes/actions/trash-note.action.ts";
import { notes } from "./modules/notes/data/tables/notes.table.ts";
import { noteCreated } from "./modules/notes/events/note-created.event.ts";
import { noteTrashed } from "./modules/notes/events/note-trashed.event.ts";
import { emptyTrash } from "./modules/notes/jobs/empty-trash.job.ts";
import { notePolicy } from "./modules/notes/policies/note.policy.ts";
import { getNote } from "./modules/notes/queries/get-note.query.ts";
import { listNotes } from "./modules/notes/queries/list-notes.query.ts";
import { listTags } from "./modules/notes/queries/list-tags.query.ts";

const definitions = [
  notes,
  notePolicy,
  noteCreated,
  noteTrashed,
  createNote,
  editNote,
  pinNote,
  trashNote,
  restoreNote,
  deleteNote,
  getNote,
  listNotes,
  listTags,
  emptyTrash,
];

/** Ada writes by default (profile writer); `.as({ profile, id })` switches person. */
export const mount = () =>
  testApp({ app: notesApp, definitions }).as({ profile: "writer", id: "p_ada" });
