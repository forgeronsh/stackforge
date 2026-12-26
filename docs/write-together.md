# A text several people write

A `document()` is a text that several people edit at once: the body of a page, the description of a
task. It belongs to a row of a table. Everyone sees what the others write as they write it, with their
cursors, and a person whose network drops keeps writing: everything comes together once it is back.

```ts
import { document } from "@stackforge/sdk";

export const pageBody = document(
  {
    name: "pages.body",
    description: "The text of a page.",
    access: "read",
    write: "write",
    table: "pages",
  },
  {
    saved: async ({ id }, ctx) => {
      await ctx.pages.patch(id, { text: await pageBody.text(ctx, id) });
    },
  },
);
```

It lives in `modules/<module>/documents/`. A document has the id of its row, needs no column of yours,
and is deleted with the row. `access` is the level that reads it, `write` the one that writes in it. The
[rights](rights.md) of the table hold too: who does not read the row does not open its document, and who
may not change it only reads.

What you may add:

- **`open({ id }, ctx)`** answers `"write"`, `"read"` or `false`, for a page shared with a few people. It
  never gives more than their levels do. When the answer changes, call `pageBody.recheck(ctx, id)` in the
  action that changed it: those who lost the page stop receiving it at once.
- **`start({ id }, ctx)`** gives the first content, as the JSON of the editor: a template, or the text an
  older version of the app kept in a column.
- **`saved({ id, people }, ctx)`** runs some seconds after a change, every ten seconds at most while people
  write. Keep the plain text for your search there, or a version in a table of yours. `people` are those
  who wrote since the last time: it runs for all of them, so without a person, as a job does.

## In a page

`useDocument` opens it. Give what it returns to an editor for Yjs, such as Tiptap:

```tsx
import { useDocument, type OpenDocument } from "@stackforge/sdk/pages";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect } from "react";

function PageBody({ id }: { id: string }) {
  const body = useDocument("pages.body", id);
  if (body.status === "closed") return <p>This page is no longer shared with you.</p>;
  return body.doc === null ? <p>Loading</p> : <Editor key={id} body={body} />;
}

function Editor({ body }: { body: OpenDocument }) {
  const editor = useEditor({
    extensions: [
      // Yjs has its own undo, which leaves what the others wrote.
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document: body.doc }),
      CollaborationCaret.configure({ provider: body.provider }),
    ],
  });
  useEffect(() => editor?.setEditable(body.write), [editor, body.write]);
  return <EditorContent editor={editor} />;
}
```

- **`status`** is `loading`, `saved`, `saving`, `offline` (it is sent once the network is back), `refused`
  (the app does not take what was written, `error` says why) or `closed` (deleted, or no longer shared).
- **`people`** are those who have it open. The name of a cursor comes from the server, never from the page
  that sends it.
- Nothing to save: it is sent as the person writes, and when they leave the page.

Use Yjs 13.6.33 (`yjs`) in your app, the version of the SDK: two copies of Yjs in a page do not
understand each other.

## On the server

| Function                         | What it does                                                        |
| -------------------------------- | ------------------------------------------------------------------- |
| `pageBody.json(ctx, id)`         | The content as the JSON of the editor, `null` when nobody wrote yet |
| `pageBody.text(ctx, id)`         | Its words, one line per block                                       |
| `pageBody.write(ctx, id, json)`  | Replaces the content, to restore a version or import a file         |
| `pageBody.recheck(ctx, id)`      | Asks `open` again for everyone who has it open                      |

They do not check who asks: the action or the query that calls them does. `write` is one more change:
those who have the page open see it, and what they are writing in the blocks that stay the same is kept.

A text is kept as the other fields are: do not write in it what belongs in a field of the
[Enclave](enclave.md). For a PDF, see [PDF documents](documents.md).

One change is 1 MiB at most, and a document 8 MiB. Put images and files in `ctx.files`, and only their
address in the text.

A row that is deleted or [erased](erase-a-row.md) takes its text with it, and a backup put back does not
return the text of an erased one. When a person is [erased](people.md), what they typed in a row that
stays is kept, since a text does not say who wrote which words; nor is it in the copy of what the app
holds about them.

## Tests

An action that writes the document and a query that reads it are tested like any other. To check who may
open it, call it as its page does:

```ts
const bob = t.as({ id: "bob", levels: ["read"] });
await expect(bob.run(pageBody, { do: "open", id: "p1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
await t.clock.advance("10 seconds"); // `saved` has run
```
