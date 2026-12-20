import { expect, test } from "vitest";

import { mount } from "../../../test-app.ts";
import { listSecrets } from "../queries/list-secrets.query.ts";
import { deleteSecret, setSecret } from "./set-secret.action.ts";

test("an admin sets an app's secret, sees it set and never reads it back", async () => {
  const { camille, org } = mount();
  expect(await camille.run(listSecrets, { app: "notes" })).toEqual({
    secrets: [
      {
        name: "NOTES_KEY",
        why: "Reads the notes service.",
        set: false,
        updated_at: null,
        updated_by: null,
      },
    ],
  });
  await camille.run(setSecret, { app: "notes", name: "NOTES_KEY", value: "k-123" });
  const listed = await camille.run(listSecrets, { app: "notes" });
  expect(listed.secrets[0]).toMatchObject({ set: true, updated_at: "2027-01-01T09:00:00Z" });
  expect(JSON.stringify(listed)).not.toContain("k-123");
  expect(org.vault.get("notes/NOTES_KEY")?.value).toBe("k-123");
  expect(await camille.run(deleteSecret, { app: "notes", name: "NOTES_KEY" })).toEqual({
    deleted: true,
  });
});

test("a secret the app does not declare is refused, and so is a member", async () => {
  const { camille, jules } = mount();
  await expect(
    camille.run(setSecret, { app: "notes", name: "OTHER_KEY", value: "x" }),
  ).rejects.toThrow(/declares no secret/);
  await expect(
    jules.run(setSecret, { app: "notes", name: "NOTES_KEY", value: "x" }),
  ).rejects.toThrow(/needs the access level `admin`/);
});
