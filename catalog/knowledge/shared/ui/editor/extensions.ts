// What the editor is made of. The text it writes is checked on the server against the same list
// (`shared/doc/doc.ts`): a block added here is added there.
import { Extension, Mark, mergeAttributes, type Extensions } from "@tiptap/core";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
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
    trailingNode: page === null ? false : { notAfter: ["paragraph"] },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: page !== null } }),
  Details.configure({ persist: true, HTMLAttributes: { class: "k-details" } }),
  DetailsSummary,
  DetailsContent,
  Ref,
  Callout,
  FileBlock.configure({ page }),
];

/** To write the page `page`. */
export const writing = (page: string): Extensions => [
  ...base(page),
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
