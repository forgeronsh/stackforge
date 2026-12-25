import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { saveRules } from "./save-rules.action.ts";
import { ofPerson } from "../queries/of-person.query.ts";

test("the rules start from the defaults and change one by one", async () => {
  const { as } = await company();
  await as.julie.run(saveRules, { rttPerYear: 8 });
  await as.julie.run(saveRules, { region: "alsace" });
  const { rules } = await as.tom.run(ofPerson, {});
  expect(rules).toMatchObject({ rttPerYear: 8, region: "alsace", paidPerMonth: 2.08 });
  await expect(as.lea.run(saveRules, { rttPerYear: 30 })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
