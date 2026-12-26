/**
 * The search across an Organization's apps on Forgeron Cloud, in workerd: asked on the address
 * of one app, it runs the query each app publishes as `search`, as the person, in the apps they
 * may open, and each answer is a line of its own.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

/** The code of every app here; each manifest says which query its app publishes as \`search\`. */
const APP = `
import { app, query, SearchInput, SearchOutput, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const find = query(
  { name: "things.find", description: "Finds (the search tests).", access: "read", input: SearchInput, output: SearchOutput },
  async ({ text, limit }, { person }) => ({
    hits: [{ title: text + " for " + person.id, path: "/things/1", detail: String(limit) }],
  }),
);
export const broken = query(
  { name: "things.broken", description: "Answers something else.", access: "read", input: SearchInput, output: z.any() },
  async () => ({ hits: [{ title: "x", path: "//evil.test/" }] }),
);
export default app({ id: "local.notes", name: "Search test", modules: [] });
`;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": entryOf(["search-app"]), "search-app": APP }) },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const install = async (body: unknown) =>
  (await (
    await worker.fetch("/__test/install?org=acme", { method: "POST", body: JSON.stringify(body) })
  ).json()) as unknown;
const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};
const at = (url: string, init: RequestInit = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: { ...(init.headers as Record<string, string>), "x-test-url": url },
  });

const app = async (name: string, action?: string, version = "1.0.0") =>
  (
    await sealedBundle({
      org: "acme",
      app: `local.${name}`,
      version: "1.0.0",
      migrations: [],
      bridges: {
        provides:
          action === undefined
            ? {}
            : { search: { action, version, hash: `sha256:${"a".repeat(64)}` } },
        consumes: {},
      },
    })
  ).files;

async function signedIn(person: string): Promise<string> {
  const { token } = (await org("startSession", person, "passkey")) as { token: string };
  const handed = await at("https://acme.forgeron.test/?app=notes", {
    headers: { cookie: `__Host-sf_org=${token}` },
  });
  const traded = await at(handed.headers.get("location") ?? "");
  return (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

const search = (cookie: string, body: unknown, headers: Record<string, string> = {}) =>
  at("https://notes-acme.forgeron.test/_sf/search", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { cookie, "x-stackforge-request": "1", ...headers },
  });

it("asks every app that publishes a search, as the person, and tells the one that fails", async () => {
  await install({
    call: { method: "configureOrganization", args: [{ handle: "acme", root: trustRoot("acme") }] },
  });
  for (const files of [
    await app("notes"),
    await app("tasks", "things.find"),
    await app("crm", "things.broken"),
    // Another major version: this platform does not know how to ask it.
    await app("later", "things.find", "2.0.0"),
  ])
    expect(await install({ files })).toMatchObject({ outcome: "live" });
  const eve = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
  await org("addToTeam", eve, "admin");
  const cookie = await signedIn(eve);

  const reply = await search(cookie, { text: " boxes " });
  expect(reply.status).toBe(200);
  const [first, ...rest] = (await reply.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { app: string });
  expect(first).toEqual({ apps: ["crm", "tasks"] });
  expect(rest.toSorted((a, b) => a.app.localeCompare(b.app))).toEqual([
    { app: "crm", failed: true },
    {
      app: "tasks",
      hits: [
        {
          title: `boxes for ${eve}`,
          path: "/things/1",
          detail: "8",
          url: "https://tasks-acme.forgeron.test/things/1",
        },
      ],
      more: false,
    },
  ]);

  expect((await search(cookie, { text: "" })).status).toBe(400);
  expect((await search("", { text: "boxes" })).status).toBe(401);
  const elsewhere = await at("https://notes-acme.forgeron.test/_sf/search", {
    method: "POST",
    body: JSON.stringify({ text: "boxes" }),
    headers: { cookie },
  });
  expect(elsewhere.status).toBe(403);
});

it("asks no app the person may not open", async () => {
  const bob = (await org("addPerson", { name: "Bob", email: "bob@acme.test" })) as string;
  const reply = await search(await signedIn(bob), { text: "boxes" });
  expect(reply.status).toBe(200);
  expect(await reply.text()).toBe('{"apps":[]}\n');
});
