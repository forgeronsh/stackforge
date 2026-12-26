import { expect, test } from "vitest";

import { Reading } from "./reading.entity.ts";

test("a reading is of a version", () => {
  const reading = { id: "do_1:1:pe_1", documentId: "do_1", personId: "pe_1", at: new Date() };
  expect(Reading.create({ ...reading, version: 1 }).version).toBe(1);
  expect(() => Reading.create({ ...reading, version: 0 })).toThrow(/version/);
});
