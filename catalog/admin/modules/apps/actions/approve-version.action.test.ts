import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { getVersions } from "../queries/get-versions.query.ts";
import { approveVersion } from "./approve-version.action.ts";

test("a waiting version shows what it asks for beyond the live one, and is approved", async () => {
  const { camille } = mount();
  const versions = await camille.run(getVersions, { app: "notes" });
  expect(versions.live?.version).toBe("1.0.0");
  expect(versions.waiting?.version.version).toBe("1.1.0");
  expect(versions.waiting?.permissions).toEqual([
    {
      permission: "email.send",
      level: "sensitive",
      why: "Mail a note to a colleague.",
      change: "new",
    },
    { permission: "mcp.expose", level: "sensitive", why: "Let Claude read notes.", change: "same" },
  ]);
  expect(await camille.run(approveVersion, { app: "notes" })).toEqual({ version: "1.1.0" });
  const after = await camille.run(getVersions, { app: "notes" });
  expect(after.waiting).toBeNull();
  expect(after.kept.map((v) => v.version)).toEqual(["1.0.0"]);
});
