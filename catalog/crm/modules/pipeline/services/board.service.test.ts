import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { stages } from "../data/tables/stages.table.ts";
import { getSetup } from "../queries/get-setup.query.ts";

test("a new CRM has a pipeline and writes nothing down", async () => {
  const app = mount();
  expect((await app.run(getSetup, {})).stages.map((s) => s.end).filter(Boolean)).toHaveLength(2);
  expect(await app.rows(stages)).toHaveLength(0);
});
