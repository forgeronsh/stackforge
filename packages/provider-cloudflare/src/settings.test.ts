/**
 * What an Organization gives to the settings and flags of an app, on the cloud's hosts in
 * workerd: kept by its Org Host, read by the app at its next request, set aside and erased with
 * the app. The rules themselves are tested in `fixtures/settings/changes.json`.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SettingChange } from "@stackforge/contracts/settings";
import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { app, flag, query, setting, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const shop = app({ id: "local.shop", name: "Shop", modules: ["shop"] });
export const above = setting({
  name: "approval.above",
  label: "Approve from",
  schema: z.number().min(0).default(500),
  scope: "team",
});
export const editor = flag({ name: "new.editor", description: "The new editor.", default: false });
export const read = query(
  { name: "shop.read", description: "What counts.", access: "read", input: z.object({}) },
  async (_, { settings, flags }) => ({
    above: settings.get(above),
    editor: flags.on(editor),
  }),
);
`;

const DECLARED = {
  settings: {
    "approval.above": {
      module: "shop",
      label: "Approve from",
      scope: "team",
      schema: { type: "number", minimum: 0, default: 500 },
      required: false,
    },
  },
  flags: { "new.editor": { module: "shop", description: "The new editor.", default: false } },
};

let worker: Workerd;
const post = async (path: string, body: object): Promise<any> => {
  const answer = await worker.fetch(path, { method: "POST", body: JSON.stringify(body) });
  return ((await answer.json()) as { result: unknown }).result;
};
const org = (method: string, ...args: unknown[]) => post("/__test/org?org=acme", { method, args });
const change = (made: SettingChange) => org("changeSetting", "local.shop", made, "acct_owner");
const read = () => post("/api/shop.read?host=acme/local.shop", {});

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.shop", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "shop",
      description: "an app with a setting and a flag",
      app: { id: "local.shop", version: "0.1.0" },
      resources: [{ kind: "database", name: "main" }],
    }),
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  await org("installApp", "local.shop", {});
  await org("settingsForTest", "local.shop", DECLARED);
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

it("gives an app what its Organization chose, at its next request", async () => {
  expect(await read()).toEqual({ above: 500, editor: false });

  expect(await change({ do: "set", name: "approval.above", to: "everyone", value: 1000 })).toEqual({
    changed: true,
  });
  expect(await read()).toEqual({ above: 1000, editor: false });
  await change({ do: "set", name: "new.editor", to: "everyone", value: true });
  expect(await read()).toEqual({ above: 1000, editor: true });

  const { settings, flags } = await org("settings", "local.shop");
  expect(settings[0].values).toEqual([
    {
      to: "everyone",
      value: 1000,
      updated_at: expect.stringMatching(/^20.*Z$/),
      updated_by: "acct_owner",
    },
  ]);
  expect(flags[0].values[0].value).toBe(true);

  await change({ do: "unset", name: "approval.above", to: "everyone" });
  expect(await read()).toEqual({ above: 500, editor: true });
});

it("refuses in a sentence what the app does not declare, and an app that is not there", async () => {
  const set = { do: "set", name: "nope", to: "everyone", value: 1 } as const;
  expect((await change(set)).refused).toContain("nope");
  expect(await org("changeSetting", "local.none", set, "acct_owner")).toEqual({
    refused: "There is no app local.none.",
  });
  expect(await org("settings", "local.none")).toBeNull();
});

it("sets them aside with a removed app, and erases them with it", async () => {
  const remove = (days: number) =>
    org("removeApp", "local.shop", { days, force: true }, "acct_owner");
  const given = async () => (await org("settings", "local.shop")).settings[0].values.length;
  await change({ do: "set", name: "approval.above", to: "everyone", value: 7 });
  await remove(30);
  expect(await org("settings", "local.shop")).toBeNull();
  await org("putBackApp", "local.shop", "acct_owner");
  expect(await given()).toBe(1);

  await remove(0);
  await org("installApp", "local.shop", {});
  await org("settingsForTest", "local.shop", DECLARED);
  expect(await given()).toBe(0);
});
