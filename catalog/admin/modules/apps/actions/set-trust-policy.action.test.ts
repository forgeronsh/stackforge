import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getTrustPolicy } from "../queries/get-trust-policy.query.ts";
import { setTrustPolicy } from "./set-trust-policy.action.ts";

test("only Official and Partner apps is off by default and an admin turns it on", async () => {
  const { camille } = mount();
  expect(await camille.run(getTrustPolicy, {})).toEqual({ only_trusted: false });
  expect(await camille.run(setTrustPolicy, { only_trusted: true })).toEqual({ only_trusted: true });
  expect(await camille.run(getTrustPolicy, {})).toEqual({ only_trusted: true });
});
