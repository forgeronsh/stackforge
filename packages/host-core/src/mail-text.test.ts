import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { replyOf, safeHtml, textOfHtml } from "./mail-text.ts";

const file = new URL("../../../fixtures/mail-text/cases.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as {
  html: { name: string; html: string; safe: string }[];
  reply: { name: string; text: string; reply: string }[];
  text: { html: string; text: string }[];
};

describe("safeHtml", () => {
  it.each(cases.html)("$name", ({ html, safe }) => {
    expect(safeHtml(html)).toBe(safe);
    // What it gave is already what it gives.
    expect(safeHtml(safe)).toBe(safe);
  });

  it.each(["<a ", "<!--", '<a title="', "<script>", "<b>", "&", "</b", "a=", "<p a"])(
    "reads 500 KB of %s at once",
    (piece) => {
      const start = performance.now();
      safeHtml(piece.repeat(500_000 / piece.length));
      safeHtml(`<p ${piece.repeat(500_000 / piece.length)}>`);
      expect(performance.now() - start).toBeLessThan(2000);
    },
  );
});

describe("replyOf", () => {
  it.each(cases.reply)("$name", ({ text, reply }) => {
    expect(replyOf(text)).toBe(reply);
  });

  it("reads a long text at once", () => {
    const start = performance.now();
    replyOf(`On ${"a ".repeat(100_000)}`);
    replyOf("Le \n".repeat(60_000));
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

it.each(cases.text)("textOfHtml: $text", ({ html, text }) => {
  expect(textOfHtml(html)).toBe(text);
});
