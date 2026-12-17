import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getVersions } from "../queries/get-versions.query.ts";
import { declineVersion } from "./decline-version.action.ts";

test("a declined version is dropped and the live one stays", async () => {
  const { camille } = mount();
  await camille.run(declineVersion, { app: "notes" });
  const versions = await camille.run(getVersions, { app: "notes" });
  expect(versions.waiting).toBeNull();
  expect(versions.live?.version).toBe("1.0.0");
});
