// What the editor is made of. The text it writes is checked on the server against the same list
// (`shared/doc/doc.ts`): a block added here is added there.
import type { OpenText } from "@stackforge/sdk/pages";
import { Extension, Mark, mergeAttributes, type Extensions } from "@tiptap/core";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";

import { safeLink } from "../../doc/doc.ts";
import { Anchors } from "./anchors.ts";
import { blocksFor } from "./blocks.ts";
import { Callout, FileBlock, Ref } from "./nodes.tsx";
import { refsFor, typed } from "./typed.tsx";

const base = (page: string | null): Extensions => [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    link: { openOnClick: page === null, isAllowedUri: (url) => safeLink(url) },
    dropcursor: { width: 2, color: "var(--info)" },
    // Yjs has its own undo, which leaves what the others wrote.
    undoRedo: false,
    trailingNode: false,
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: page !== null } }),
  // Folding is for oneself: the others keep what they opened.
  Details.configure({ persist: page === null, HTMLAttributes: { class: "k-details" } }),
  DetailsSummary,
  DetailsContent,
  Ref,
  Callout,
  FileBlock.configure({ page }),
];

/**
 * An empty line at the end, to go on writing after a table or a picture. Only after what this
 * person wrote: if each screen added its own, there would be one per person.
 */
const LastLine = Extension.create({
  name: "lastLine",
  addProseMirrorPlugins: () => [
    new Plugin({
      appendTransaction(trs, _old, { doc, tr, schema }) {
        const mine = trs.some((one) => one.docChanged) && !trs.some(isChangeOrigin);
        return mine && doc.lastChild?.type.name !== "paragraph"
          ? tr.insert(doc.content.size, schema.nodes["paragraph"]!.create())
          : null;
      },
    }),
  ],
});

/** The text of a page, open: what is written in it goes to everyone. */
export type OpenBody = OpenText & {
  doc: NonNullable<OpenText["doc"]>;
  provider: NonNullable<OpenText["provider"]>;
};

/** To write the page `page`, with the others who have it open. */
export const writing = (page: string, { doc, provider }: OpenBody): Extensions => [
  ...base(page),
  Collaboration.configure({ document: doc }),
  CollaborationCaret.configure({ provider }),
  LastLine,
  Placeholder.configure({
    includeChildren: true,
    placeholder: ({ node, editor }) =>
      node.type.name === "heading"
        ? "Title"
        : node.type.name === "detailsSummary"
          ? "What is folded here"
          : editor.isEmpty
            ? "Write, or type / to add a block"
            : "Type / to add a block",
  }),
  Anchors,
  typed("/", blocksFor),
  typed("@", refsFor),
];

const change = (name: "added" | "removed", tag: "ins" | "del") =>
  Mark.create({
    name,
    parseHTML: () => [{ tag }],
    renderHTML: ({ HTMLAttributes }) => [tag, mergeAttributes(HTMLAttributes), 0],
  });

/** To show a text, or what a version changed in it. */
export const reading: Extensions = [
  ...base(null),
  change("added", "ins"),
  change("removed", "del"),
  Extension.create({
    name: "change",
    addGlobalAttributes: () => [
      {
        types: ["ref", "file", "horizontalRule"],
        attributes: {
          change: {
            default: null,
            renderHTML: ({ change: kind }) => (kind ? { "data-change": kind } : {}),
          },
        },
      },
    ],
  }),
];
