/**
 * The machines of an Organization, on the cloud's hosts in workerd: a program calls an app with a
 * key of its own, for the levels it was given, and stops at once when it is stopped.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, root } from "../test/bundle.ts";
import { COMPANY_ISSUER } from "../test/company-service.ts";
import { machineHeader } from "./actor.ts";
import type { MachineView, NewKey } from "./machines.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, query, route, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
import { createWorker } from ${JSON.stringify(join(root, "packages/sdk/src/worker.ts"))};

const crm = app({ id: "acme.crm", name: "CRM", modules: ["crm"] });
const input = z.object({});
const who = query({ name: "crm.who", description: "Who.", access: "read", input }, (_, { caller }) => caller);
const mine = query({ name: "crm.mine", description: "Mine.", access: "read", input }, (_, { person }) => person.id);
const add = action({ name: "crm.add", description: "Add.", access: "write", input }, () => "added");
const feed = route(
  { name: "crm.feed", description: "Feed.", method: "GET", path: "/feed", access: "read" },
  ({ request }) => Response.json([request.headers.get("authorization"), request.headers.get("cookie")]),
);
export default createWorker({ definitions: [crm, who, mine, add, feed] });
`;

let worker: Workerd;

const org = async (method: string, ...args: unknown[]): Promise<any> => {
  const answer = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await answer.json()) as { result: unknown }).result;
};
const change = async (body: object): Promise<any> => org("changeMachine", body, "acct_owner");

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": APP }) },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/acme.crm", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "crm",
      description: "an app machines call",
      app: { id: "acme.crm", version: "0.1.0" },
      resources: [],
    }),
  });
  for (const id of ["acme.crm", "acme.other"]) await org("installApp", id, {});
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const call = (path: string, key: string, init: RequestInit = {}, app = "crm") =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      authorization: `Bearer ${key}`,
      ...(init.headers as Record<string, string>),
      "x-test-url": `https://${app}-acme.forgeron.test${path}`,
    },
  });
const post = (action: string, key: string) =>
  call(`/api/${action}`, key, { method: "POST", body: "{}" });
const create = async (name: string, levels: string[]): Promise<NewKey> =>
  (await change({ do: "create", name, access: { crm: levels }, days: 30 })).key;
const seen = async (name: string): Promise<MachineView> =>
  (await org("machines")).find((m: MachineView) => m.name === name);

it("calls the actions and routes of an app it was given, in its own name", async () => {
  const { key } = await create("export", ["read"]);
  const answer = (await (await post("crm.who", key)).json()) as { result: unknown };
  const { id } = await seen("export");
  expect(answer.result).toEqual({ kind: "machine", id, levels: ["read"] });
  expect((await post("crm.add", key)).status).toBe(403);
  // What it may call is described at one address, for the generator of its client.
  const described = await (await call("/api/openapi.json", key)).json();
  expect(Object.keys((described as { paths: object }).paths)).toEqual([
    "/api/crm.mine",
    "/api/crm.who",
  ]);
  // The app sees neither the key nor a session sent with it.
  const feed = await call("/feed", key, { headers: { cookie: "__Host-sf_app=x" } });
  expect(await feed.json()).toEqual([null, null]);
});

it("is never taken for a person", async () => {
  const { key } = await create("not-a-person", ["read"]);
  const refused = await post("crm.mine", key);
  expect(refused.status).toBe(403);
  expect(await refused.text()).toContain("a machine is calling");
  // An SDK from before machines takes any actor with an `id` for a person.
  const header = JSON.parse(machineHeader({ id: "mch_x", name: "x", levels: ["read"] }));
  expect(header).not.toHaveProperty("id");
});

it("opens nothing else: another app, what is made for people, a wrong key", async () => {
  const { key } = await create("narrow", ["read"]);
  expect((await call("/api/x", key, {}, "other")).status).toBe(403);
  for (const path of ["/mcp", "/cli", "/_sf/launcher", "/_sf/session?code=x"])
    expect([path, (await call(path, key)).status]).toEqual([path, 404]);
  const wrong = await post("crm.who", `${key.slice(0, -1)}${key.endsWith("a") ? "b" : "a"}`);
  expect(wrong.status).toBe(401);
  expect(wrong.headers.get("www-authenticate")).toBe("Bearer");
});

it("replaces a key without a cut, and ends the old one at once", async () => {
  const old = await create("rotating", ["read"]);
  const next = (await change({ do: "add-key", name: "rotating", days: 30 })).key as NewKey;
  expect((await post("crm.who", old.key)).status).toBe(200);
  expect((await post("crm.who", next.key)).status).toBe(200);
  await change({ do: "end-key", name: "rotating", key: old.id });
  expect((await post("crm.who", old.key)).status).toBe(401);
  expect((await post("crm.who", next.key)).status).toBe(200);
  const { keys } = await seen("rotating");
  expect(keys).toEqual([expect.objectContaining({ id: next.id, used: expect.any(Number) })]);
  expect(JSON.stringify(await org("machines"))).not.toContain(next.key);
});

it("stops at once, starts again with the same key, and is gone once removed", async () => {
  const { key } = await create("stopped", ["read"]);
  await change({ do: "stop", name: "stopped" });
  expect((await post("crm.who", key)).status).toBe(401);
  await change({ do: "start", name: "stopped" });
  expect((await post("crm.who", key)).status).toBe(200);
  await change({ do: "access", name: "stopped", access: { crm: [] } });
  expect((await post("crm.who", key)).status).toBe(403);
  await change({ do: "remove", name: "stopped" });
  expect((await post("crm.who", key)).status).toBe(401);
});

it("refuses a change that makes no sense, and keeps nothing of it", async () => {
  const created = (name: string, access: object) =>
    change({ do: "create", name, access, days: 30 });
  expect(await created("x", {})).toHaveProperty("refused");
  expect((await created("typo", { crm: ["fly"] })).refused).toContain("no access level fly");
  expect((await created("typo", { crn: ["read"] })).refused).toBe("There is no app crn.");
  expect(await seen("typo")).toBeUndefined();
  await created("twice", {});
  expect((await created("twice", {})).refused).toBe("There is already a machine twice.");
});

const HOME = "https://acme.forgeron.test";
const REPOSITORY = { repository: "Acme/site", repository_id: "42", ref: "refs/heads/main" };
/** What a program gets with a token of the service it runs on. */
const exchange = async (machine: string, claims: object): Promise<Response> => {
  const token = await org("runForTest", { aud: HOME, ...claims });
  return worker.fetch("/", {
    method: "POST",
    headers: { "x-test-url": `${HOME}/machines/token` },
    body: new URLSearchParams({ client_id: machine, client_assertion: token }),
  });
};
const passed = async (reply: Response) =>
  ((await reply.json()) as { access_token: string }).access_token;

it("takes the token of the service a program runs on, with no key to keep", async () => {
  const trust = {
    issuer: COMPANY_ISSUER,
    claims: { repository: "acme/site", ref: "refs/heads/main" },
  };
  const made = await change({ do: "create", name: "ci", access: { crm: ["read"] }, trust });
  expect(made).toEqual({ key: null });
  expect(await seen("ci")).toMatchObject({ keys: [], trusts: [{ ...trust, used: null }] });

  const reply = await exchange("ci", REPOSITORY);
  expect([reply.status, reply.headers.get("cache-control")]).toEqual([200, "no-store"]);
  const key = await passed(reply);
  const { id, trusts } = await seen("ci");
  expect(await (await post("crm.who", key)).json()).toMatchObject({
    result: { kind: "machine", id, levels: ["read"] },
  });
  expect(trusts[0]).toMatchObject({ used: expect.any(Number) });

  const refused = async (machine: string, claims: object, why: string) => {
    const no = await exchange(machine, { ...REPOSITORY, ...claims });
    expect(no.status).toBe(401);
    expect(await no.json()).toEqual({
      error: "invalid_client",
      error_description: expect.stringContaining(why),
    });
  };
  await refused("ci", { ref: "refs/heads/other" }, "trusts: ref");
  await refused("ci", { aud: "https://other.forgeron.test" }, "trusts: audience");
  await refused("ci", { exp: 1 }, "trusts: time");
  await refused("ci", { iss: "https://elsewhere.example" }, "No machine");
  await refused("nobody", {}, "No machine");
  // The name was freed and somebody else took it: the id tells them apart. A new name of the
  // same repository changes nothing.
  await refused("ci", { repository_id: "43" }, "trusts: repository_id");
  expect((await exchange("ci", { ...REPOSITORY, repository: "acme/web" })).status).toBe(200);

  await change({ do: "stop", name: "ci" });
  expect((await post("crm.who", key)).status).toBe(401);
  await refused("ci", {}, "No machine");
  await change({ do: "start", name: "ci" });
  expect((await post("crm.who", key)).status).toBe(200);
  // The keys given for it end with it.
  await change({ do: "end-trust", name: "ci", id: trusts[0]?.id });
  expect((await post("crm.who", key)).status).toBe(401);
  await refused("ci", {}, "No machine");
});

it("trusts only a service that answers, at a public address", async () => {
  await change({ do: "create", name: "trusting", access: {}, days: 30 });
  const trust = (issuer: string) =>
    change({ do: "trust", name: "trusting", trust: { issuer, claims: { sub: "x" } } });
  expect((await trust("https://nobody.example")).refused).toContain("No service");
  expect((await trust("https://ci.internal")).refused).toContain("public name");
  expect((await trust("http://id.acme.example")).refused).toContain("public name");
  expect(await trust(COMPANY_ISSUER)).toEqual({ key: null });
  expect((await seen("trusting")).trusts).toHaveLength(1);
});
