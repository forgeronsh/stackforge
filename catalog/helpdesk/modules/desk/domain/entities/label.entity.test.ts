import { expect, test } from "vitest";

import { Label } from "./label.entity.ts";

test("two labels with the same letters are the same label", () => {
  const label = Label.create({ id: "lb_1", name: " Returns ", color: "amber" });
  expect(label.name).toBe("Returns");
  expect(Label.sameName(label, "returns")).toBe(true);
  expect(Label.sameName(label, "return")).toBe(false);
});
