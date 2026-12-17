import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getVersions } from "../queries/get-versions.query.ts";
import { approveVersion } from "./approve-version.action.ts";
import { rollBack } from "./roll-back.action.ts";

test("an admin rolls back to the kept version", async () => {
  const { camille } = mount();
  await camille.run(approveVersion, { app: "notes" });
  expect(await camille.run(rollBack, { app: "notes", to: "1.0.0" })).toEqual({ version: "1.0.0" });
});

test("a version the server does not keep is refused", async () => {
  const { camille } = mount();
  await expect(camille.run(rollBack, { app: "notes", to: "0.9.0" })).rejects.toThrow(
    /keeps no version/,
  );
  expect((await camille.run(getVersions, { app: "notes" })).live?.version).toBe("1.0.0");
});
