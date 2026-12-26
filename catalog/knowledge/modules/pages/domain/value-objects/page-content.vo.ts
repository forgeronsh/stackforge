import { vo, z, type RichText } from "@stackforge/sdk";

import { compare, summary } from "../../../../shared/doc/diff.ts";
import { plainText, problem, refs, sameText, type DocNode } from "../../../../shared/doc/doc.ts";
import { fromMarkdown, toMarkdown } from "../../../../shared/doc/markdown.ts";

/** Characters of one text, as JSON: a long book, not a database. */
const MAX_TEXT = 900_000;

/** The text of a page, as its editor writes it (Tiptap JSON). */
export const PageContent = vo(
  "PageContent",
  z
    .object({
      type: z.literal("doc"),
      content: z.array(z.record(z.string(), z.unknown())).min(1),
    })
    .superRefine((doc, ctx) => {
      const why =
        JSON.stringify(doc).length > MAX_TEXT
          ? "This page is too long: split it."
          : problem(doc as unknown as DocNode);
      if (why !== null) ctx.addIssue({ code: "custom", message: why });
    }),
  {
    /** Its words, a line per block: what the search reads. */
    plain: (doc): string => plainText(node(doc)),
    people: (doc): string[] => refs(node(doc), "person"),
    pages: (doc): string[] => refs(node(doc), "page"),
    markdown: (doc): string => toMarkdown(node(doc)),
    /** Whether two texts say the same, however each was kept. */
    isSame: (doc, other: PageText): boolean => sameText(node(doc), node(other)),
    /** One line for the history. */
    changeTo: (doc, next: PageText): string => summary(node(doc), node(next)),
    /** The text `next`, with what it added and removed. */
    compareTo: (doc, next: PageText): DocNode => compare(node(doc), node(next)),
  },
);

export type PageText = Readonly<{ type: "doc"; content: Record<string, unknown>[] }>;

export const BLANK: PageText = { type: "doc", content: [{ type: "paragraph" }] };

/** With an empty line at its end, where a person goes on writing after a table or a picture. */
export const withLastLine = (doc: PageText): PageText =>
  doc.content.at(-1)?.["type"] === "paragraph"
    ? doc
    : { ...doc, content: [...doc.content, { type: "paragraph" }] };

/** The same text, as a shared text takes it. */
export const asRich = (doc: PageText): RichText => doc as unknown as RichText;

export const readMarkdown = (source: string): PageText =>
  fromMarkdown(source) as unknown as PageText;

const node = (doc: PageText): DocNode => doc as unknown as DocNode;
