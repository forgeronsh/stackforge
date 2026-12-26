import { expect, test } from "vitest";

import { Notice, NoticeKind, type NoticeRow } from "./notice.entity.ts";

test("every kind of notice reads as a sentence", () => {
  const line = (kind: (typeof NoticeKind.options)[number], title = "Returns") =>
    Notice.line({} as NoticeRow, kind, "Léa", title);
  expect(line("mention")).toBe("Léa mentions you in Returns");
  expect(line("access", "")).toBe("Léa asks to open an untitled page");
  for (const kind of NoticeKind.options) expect(line(kind)).toMatch(/^Léa \S.* Returns$/);
});
