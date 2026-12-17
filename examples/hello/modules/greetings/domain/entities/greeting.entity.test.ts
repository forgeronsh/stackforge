import { expect, test } from "vitest";

import { Greeting } from "./greeting.entity.ts";

test("a greeting needs a name", () => {
  expect(() => Greeting.create({ id: "g", name: " ", message: "", saidAt: new Date() })).toThrow(
    /too_small|at least/i,
  );
});
