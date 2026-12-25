import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { saveRule } from "../actions/save-rule.action.ts";
import { listRules } from "./list-rules.query.ts";

test("the rules come in the order they run", async () => {
  const app = mount();
  await app.run(saveRule, { when: { on: "wrote" }, steps: [{ do: "tell" }] });
  await app.run(saveRule, { when: { on: "opened" }, steps: [{ do: "solve" }], on: false });
  expect((await app.run(listRules, {})).map((r) => [r.when.on, r.on])).toEqual([
    ["wrote", true],
    ["opened", false],
  ]);
});
