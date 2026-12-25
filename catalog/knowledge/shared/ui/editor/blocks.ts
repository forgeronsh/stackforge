// The blocks a page is made of, as the `/` menu offers them and as a block turns into another.
import {
  AtSignIcon,
  BulbIcon,
  CheckListIcon,
  CodeIcon,
  Heading01Icon,
  Heading02Icon,
  Image01Icon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  ListCollapseIcon,
  MinusSignIcon,
  QuoteDownIcon,
  Table01Icon,
  TextIcon,
  type IconDefinition,
} from "@forgeron/icons";
import type { ChainedCommands, Editor } from "@tiptap/core";

import type { Item } from "./typed.tsx";

const block = (
  group: string,
  label: string,
  icon: IconDefinition,
  hint: string,
  words: string,
  run: (chain: ChainedCommands) => ChainedCommands,
): Item => ({
  ...{ group, label, icon, hint, words },
  run: (editor, range) => void run(editor.chain().focus().deleteRange(range)).run(),
});

const BLOCKS: Item[] = [
  block("Text", "Text", TextIcon, "", "paragraph", (c) => c.setParagraph()),
  block("Text", "Title", Heading01Icon, "##", "heading h2", (c) => c.setHeading({ level: 2 })),
  block("Text", "Small title", Heading02Icon, "###", "heading h3", (c) =>
    c.setHeading({ level: 3 }),
  ),
  block("Text", "List", LeftToRightListBulletIcon, "-", "bullet", (c) => c.toggleBulletList()),
  block("Text", "Steps", LeftToRightListNumberIcon, "1.", "numbered ordered", (c) =>
    c.toggleOrderedList(),
  ),
  block("Text", "Checklist", CheckListIcon, "[ ]", "todo task", (c) => c.toggleTaskList()),
  block("Text", "Folded text", ListCollapseIcon, "", "toggle details", (c) => c.setDetails()),
  block("Text", "Note", BulbIcon, "", "callout info warning", (c) =>
    c.insertContent({ type: "callout", content: [{ type: "paragraph" }] }),
  ),
  block("Text", "Quote", QuoteDownIcon, ">", "", (c) => c.setBlockquote()),
  block("Text", "Code", CodeIcon, "```", "", (c) => c.setCodeBlock()),
  block("Text", "Line", MinusSignIcon, "---", "divider rule", (c) => c.setHorizontalRule()),
  block("Insert", "Table", Table01Icon, "", "", (c) =>
    c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  ),
  block("Insert", "Picture or file", Image01Icon, "", "photo image pdf upload", (c) =>
    c.insertContent({ type: "file" }),
  ),
  block("Insert", "Person or page", AtSignIcon, "@", "mention link", (c) => c.insertContent("@")),
];

export const blocksFor = (text: string): Item[] =>
  BLOCKS.filter((b) => `${b.label} ${b.words}`.toLowerCase().includes(text.toLowerCase()));

/** The kinds a block of text turns into: its name, the node, what tells it apart. */
export const KINDS: [label: string, node: string, attrs?: Record<string, unknown>][] = [
  ["Text", "paragraph"],
  ["Title", "heading", { level: 2 }],
  ["Small title", "heading", { level: 3 }],
  ["List", "bulletList"],
  ["Steps", "orderedList"],
  ["Checklist", "taskList"],
  ["Quote", "blockquote"],
];

export const kindOf = (editor: Editor): string =>
  [...KINDS].reverse().find(([, node, attrs]) => editor.isActive(node, attrs))?.[0] ?? "Text";

/** Turns the block that holds the cursor into another kind. */
export function turnInto(editor: Editor, label: string): void {
  editor.chain().focus().clearNodes().run();
  const { from } = editor.state.selection;
  if (label !== "Text") BLOCKS.find((b) => b.label === label)?.run(editor, { from, to: from });
}
