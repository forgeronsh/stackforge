import { expect, test } from "vitest";

import { company } from "../../../test-app.ts";
import { overview } from "./overview.query.ts";

test("a contract shows to the person, those above and HR", async () => {
  const { as, ids } = await company();
  const contractOf = async (who: keyof typeof as, id: string) =>
    (await as[who].run(overview, {})).people.find((p) => p.id === id)?.contract;
  expect(await contractOf("tom", ids.tom)).toBe("permanent");
  expect(await contractOf("lea", ids.tom)).toBe("permanent");
  expect(await contractOf("camille", ids.tom)).toBe("permanent");
  expect(await contractOf("julie", ids.tom)).toBe("permanent");
  expect(await contractOf("tom", ids.lea)).toBeNull();
  expect(await contractOf("lea", ids.julie)).toBeNull();
});
