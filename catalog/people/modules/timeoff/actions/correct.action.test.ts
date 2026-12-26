import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { correct } from "./correct.action.ts";
import { saveRules } from "./save-rules.action.ts";
import { ofPerson } from "../queries/of-person.query.ts";

test("HR sets what is left, and the difference is kept", async () => {
  const { as, ids } = await company();
  await as.julie.run(saveRules, { counting: true });
  const set = (left: number) => as.julie.run(correct, { personId: ids.tom, kind: "paid", left });
  expect((await set(12.5)).days).toBe(12.5);
  expect((await set(10)).days).toBe(-2.5);
  const left = async (who: keyof typeof as) =>
    (await as[who].run(ofPerson, { personId: ids.tom })).left;
  expect(await left("lea")).toEqual({ paid: 10, rtt: 0 });
  const one = { personId: ids.tom, kind: "paid", left: 30 } as const;
  await expect(as.tom.run(correct, one)).rejects.toMatchObject({ code: "FORBIDDEN" });
  // A colleague learns nothing.
  const lea = await as.tom.run(ofPerson, { personId: ids.lea });
  expect(lea).toMatchObject({ left: null, leaves: [] });
});
