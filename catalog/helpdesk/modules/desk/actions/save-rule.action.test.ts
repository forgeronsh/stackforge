import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { saveRule } from "./save-rule.action.ts";

test("adds a rule at the end, then switches it off", async () => {
  const app = mount();
  const rule = await app.run(saveRule, {
    when: { on: "opened" },
    conditions: [{ field: "customer", op: "is", value: "key" }],
    steps: [{ do: "priority", priority: 1 }],
  });
  expect(rule).toMatchObject({ on: true, position: 0 });
  expect(await app.run(saveRule, { id: rule.id, on: false })).toEqual({ ...rule, on: false });
});

test.each([
  ["a fact", { conditions: [{ field: "weather", op: "is", value: "key" }] }, "INVALID_INPUT"],
  ["an inbox", { conditions: [{ field: "inbox", op: "is", value: "in_no" }] }, "INVALID_INPUT"],
  ["a label", { steps: [{ do: "label", labelId: "lb_none" }] }, "NOT_FOUND"],
  ["a saved reply", { steps: [{ do: "reply", replyId: "sr_none" }] }, "NOT_FOUND"],
  ["a step", { steps: undefined }, "INVALID_INPUT"],
] as const)("refuses %s that does not exist", async (_what, wrong, code) => {
  const input = { when: { on: "opened" }, steps: [{ do: "solve" }], ...wrong };
  await expect(mount().run(saveRule, input as never)).rejects.toMatchObject({ code });
});
