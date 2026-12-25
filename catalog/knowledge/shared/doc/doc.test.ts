import { expect, test } from "vitest";

import { compare, summary } from "./diff.ts";
import { plainText, problem, refs, safeLink, type DocNode } from "./doc.ts";
import { fromMarkdown, toMarkdown } from "./markdown.ts";

const SOURCE = `## When a box comes back

Scan the *label*, then ask [Sacha](person:p_sacha). See [Opening](page:pg_open) and [**the site**](https://a.example).

- [x] Take a photo
- [ ] Ask for the credit note

1. First
2. Second
   - deeper

| Case | Within |
| --- | --- |
| Damaged | 48 h |

> Hello, we received it.

\`\`\`sh
ls -l
\`\`\`
`;

test("Markdown goes in and comes back the same", () => {
  const doc = fromMarkdown(SOURCE);
  expect(problem(doc)).toBeNull();
  expect(toMarkdown(doc)).toBe(SOURCE);
  expect(fromMarkdown(toMarkdown(doc))).toEqual(doc);
});

test("signs that mean something in Markdown stay what was typed", () => {
  const doc: DocNode = {
    type: "doc",
    content: ["a * b_c [d] & <e>", "1. not a list", "- nor this", "# nor this"].map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
  expect(fromMarkdown(toMarkdown(doc))).toEqual(doc);
});

test("the search reads a line per block, and the people and pages it names", () => {
  const doc = fromMarkdown(SOURCE);
  expect(plainText(doc).split("\n").slice(0, 3)).toEqual([
    "When a box comes back",
    "Scan the label, then ask @Sacha. See Opening and the site.",
    "Take a photo",
  ]);
  expect(refs(doc, "person")).toEqual(["p_sacha"]);
  expect(refs(doc, "page")).toEqual(["pg_open"]);
});

test("a script, an unknown block and a text too deep are refused", () => {
  expect(safeLink("javascript:alert(1)")).toBe(false);
  expect(safeLink("https://a.example")).toBe(true);
  const holding = (node: DocNode): DocNode => ({ type: "doc", content: [node] });
  expect(problem(holding({ type: "iframe" }))).toContain("iframe");
  const bad = { type: "link", attrs: { href: "javascript:alert(1)" } };
  expect(
    problem(holding({ type: "paragraph", content: [{ type: "text", text: "x", marks: [bad] }] })),
  ).toContain("link");
  let deep: DocNode = { type: "paragraph" };
  for (let i = 0; i < 100; i += 1) deep = { type: "blockquote", content: [deep] };
  expect(problem(holding(deep))).toContain("too big");
  expect(plainText(fromMarkdown("[x](javascript:alert(1))"))).toBe("x");
});

const marks = (doc: DocNode) => {
  const out: string[] = [];
  const visit = (node: DocNode): void => {
    const change = node.marks?.find((m) => m.type === "added" || m.type === "removed")?.type;
    if (change) out.push(`${change}: ${node.text}`);
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return out;
};

test("a comparison marks the words that changed, and no other", () => {
  const from = fromMarkdown("## Gate 3\n\nOpen between 9:00 and 12:00.\n\nGone.");
  const to = fromMarkdown("## Gate 3\n\nOpen between 8:00 and 16:00.\n\nNew rule here.");
  expect(marks(compare(from, to))).toEqual([
    "removed: 9",
    "added: 8",
    "removed: 12",
    "added: 16",
    "added: New rule here.",
    "removed: Gone.",
  ]);
  expect(marks(compare(to, to))).toEqual([]);
});

test("a comparison goes inside lists and tables", () => {
  const from = fromMarkdown("- one\n- two\n\n| A | B |\n| --- | --- |\n| Support | 48 h |");
  const to = fromMarkdown("- one\n- two\n- three\n\n| A | B |\n| --- | --- |\n| Support | 24 h |");
  expect(marks(compare(from, to))).toEqual(["added: three", "removed: 48", "added: 24"]);
});

test("the history says what changed in one line", () => {
  const at = (source: string) => fromMarkdown(source);
  expect(summary(at("A."), at("A.\n\nOn Saturdays, use rack 4."))).toBe(
    "Added “On Saturdays, use rack 4.”",
  );
  expect(summary(at("A.\n\nB is gone."), at("A."))).toBe("Removed “B is gone.”");
  expect(summary(at("Within 48 h"), at("Within 24 h"))).toBe("Changed to “24”");
  expect(summary(at("A"), at("A"))).toBe("Changed the layout");
});
