import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listRules } from "../queries/list-rules.query.ts";
import { deleteRule } from "./delete-rule.action.ts";
import { saveRule } from "./save-rule.action.ts";

test("a deleted rule no longer runs, and comes back with restore", async () => {
  const app = mount();
  const { id } = await app.run(saveRule, { when: { on: "wrote" }, steps: [{ do: "tell" }] });
  await app.run(deleteRule, { id });
  expect(await app.run(listRules, {})).toEqual([]);
  await app.run(deleteRule, { id, restore: true });
  expect(await app.run(listRules, {})).toHaveLength(1);
});
