import { expect, test } from "vitest";

import { problem, type DocNode } from "../../doc/doc.ts";
import { TEMPLATES } from "./templates.ts";

test.each(TEMPLATES)("the server takes the text of $name", ({ content }) => {
  expect(problem({ type: "doc", content } as DocNode)).toBeNull();
});
