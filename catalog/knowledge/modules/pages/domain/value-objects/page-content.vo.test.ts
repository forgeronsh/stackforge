import { expect, test } from "vitest";

import { BLANK, PageContent, readMarkdown } from "./page-content.vo.ts";

test("a text that is not one of the editor is refused, with the reason", () => {
  const read = (content: Record<string, unknown>[]) =>
    PageContent.safeParse({ type: "doc", content });
  expect(read([{ type: "paragraph" }]).success).toBe(true);
  expect(read([{ type: "script" }]).error?.issues[0]?.message).toContain("script");
  const long = [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(1_000_000) }] }];
  expect(read(long).error?.issues[0]?.message).toContain("too long");
});

test("it gives its words, the people and the pages it names, and what changed", () => {
  const doc = readMarkdown("Ask [Sacha](person:p_sacha), or read [Returns](page:pg_1).");
  expect(PageContent.plain(doc)).toBe("Ask @Sacha, or read Returns.");
  expect(PageContent.people(doc)).toEqual(["p_sacha"]);
  expect(PageContent.pages(doc)).toEqual(["pg_1"]);
  expect(PageContent.changeTo(BLANK, doc)).toBe("Added “Ask @Sacha, or read Returns.”");
});
