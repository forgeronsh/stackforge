import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getTrustPolicy } from "../queries/get-trust-policy.query.ts";
import { setTrustPolicy } from "./set-trust-policy.action.ts";

test("the trust rules are off by default and an admin turns them on", async () => {
  const { camille } = mount();
  expect(await camille.run(getTrustPolicy, {})).toEqual({
    only_trusted: false,
    official_builds_only: false,
  });
  expect(await camille.run(setTrustPolicy, { only_trusted: true })).toEqual({
    only_trusted: true,
    official_builds_only: false,
  });
  expect(
    await camille.run(setTrustPolicy, { only_trusted: true, official_builds_only: true }),
  ).toEqual({ only_trusted: true, official_builds_only: true });
  expect(await camille.run(getTrustPolicy, {})).toEqual({
    only_trusted: true,
    official_builds_only: true,
  });
});
