import { expect, test } from "vitest";

import { Document, isEmpty, readingId, type DocumentRow } from "./document.entity.ts";

const row: DocumentRow = Document.create({
  id: "do_1",
  name: "Remote work charter",
  text: "",
  fileKey: null,
  must: true,
  version: 2,
  publishedOn: "2026-12-14",
  archived: false,
});

test("a document has a text or a file", () => {
  expect(isEmpty(row)).toBe(true);
  expect(isEmpty({ ...row, text: "Two days a week." })).toBe(false);
  expect(isEmpty({ ...row, fileKey: "documents/fi_1" })).toBe(false);
});

test("a new version is read again", () => {
  expect(readingId(row, "pe_1")).not.toBe(readingId({ ...row, version: 3 }, "pe_1"));
});
