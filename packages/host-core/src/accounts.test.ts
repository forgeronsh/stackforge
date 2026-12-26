import { expect, test } from "vitest";

import { Accounts, OAUTH_LABEL, accountKey } from "./accounts.ts";
import { utf8 } from "./bytes.ts";
import type { ConnectorDeclaration } from "./connectors.ts";

const APP = "moreau.crm";
const SCOPE = "https://www.googleapis.com/auth/calendar";
const identity = `h.${btoa(JSON.stringify({ email: "marie@moreau.fr" }))}.s`;

/** A service that gives each token to renew with once, as the strict ones do. */
function setUp(declared: Partial<ConnectorDeclaration> = {}) {
  const connector = {
    name: "agenda",
    type: "google",
    mode: "delegated" as const,
    scopes: [SCOPE],
    why: "Reads it.",
    ...declared,
  };
  const vault = new Map<string, string>();
  const flows = new Map<string, string>();
  const key = (...parts: string[]) => JSON.stringify(parts);
  const at = { now: 0 };
  const service = { calls: 0, next: 0, refresh: "", down: false, scope: SCOPE };
  let drawn = 0;
  const accounts = new Accounts({
    open: async (...row) => vault.get(key(...row)),
    keep: async (app, person, name, value) => vault.set(key(app, person, name), value),
    forget: (...row) => vault.delete(key(...row)),
    known: () => new Map(),
    declared: (app) => (app === APP ? [connector] : []),
    flows: {
      put: (state, flow) => void flows.set(state, flow),
      take: (state) => {
        const flow = flows.get(state) ?? null;
        flows.delete(state);
        return flow;
      },
    },
    outside: async ({ body }) => {
      service.calls += 1;
      await new Promise((done) => setTimeout(done, 5));
      const form = new URLSearchParams(new TextDecoder().decode(body!));
      const answer = (status: number, value: unknown) => ({
        status,
        headers: [],
        body: utf8(JSON.stringify(value)),
      });
      if (service.down) return answer(503, {});
      const renews = form.get("grant_type") === "refresh_token";
      if (renews && form.get("refresh_token") !== service.refresh)
        return answer(400, { error: "invalid_grant" });
      service.next += 1;
      service.refresh = `r-${service.next}`;
      return answer(200, {
        access_token: `a-${service.next}`,
        refresh_token: service.refresh,
        expires_in: 3600,
        scope: `openid ${service.scope}`,
        id_token: identity,
      });
    },
    now: () => at.now,
    random: () => `random-${(drawn += 1)}`,
    ownDomains: ["forgeron.run"],
    callback: () => "https://moreau.forgeron.run/_sf/connect/callback",
  });
  vault.set(key(OAUTH_LABEL, "", "google"), JSON.stringify({ client_id: "g", client_secret: "s" }));
  const token = async (person: string | null, stale?: string) => {
    const found = await accounts.connection(APP, "agenda", person, stale);
    return found?.auth.kind === "bearer" ? found.auth.token : undefined;
  };
  /** Marie goes to the service and comes back. */
  const connect = async (by: string | null = "marie", back: Record<string, string> = {}) => {
    const started = await accounts.start(APP, "agenda", {
      by: "marie",
      person: "marie",
      back: null,
    });
    if (!started.ok) throw new Error(started.why);
    const state = new URL(started.url).searchParams.get("state")!;
    const query = new URLSearchParams({ state, code: "c", ...back });
    return { done: await accounts.finish(query, by), query };
  };
  return { accounts, vault, at, service, token, connect, connector, key };
}

test("a person connects their account, for themself alone", async () => {
  const { accounts, token, connect } = setUp();
  expect(await token("marie")).toBeUndefined();
  expect((await connect()).done).toMatchObject({ ok: true, person: "marie" });
  expect(await token("marie")).toBe("a-1");
  expect(await token("paul")).toBeUndefined();
  expect(await token(null)).toBeUndefined();
  expect(await accounts.ofPerson(APP, "marie")).toMatchObject([
    { name: "agenda", connected: true, account: "marie@moreau.fr" },
  ]);
  expect(accounts.disconnect(APP, "agenda", "marie")).toBe(true);
  expect(await token("marie")).toBeUndefined();
});

test("nobody connects their account for another person, and an address serves once", async () => {
  const { accounts, token, connect } = setUp();
  expect((await connect("paul")).done).toMatchObject({ ok: false });
  expect((await connect(null)).done).toMatchObject({ ok: false });
  const { query } = await connect();
  expect(await accounts.finish(query, "marie")).toMatchObject({ ok: false });
  expect(await token("marie")).toBe("a-1");
});

test("a flow ends after ten minutes, and a scope left out connects nothing", async () => {
  const { accounts, at, service, token, connect } = setUp();
  service.scope = "email";
  const { done } = await connect();
  expect(done).toMatchObject({ ok: false, why: expect.stringContaining(SCOPE) });
  const started = await accounts.start(APP, "agenda", { by: "marie", person: "marie", back: null });
  const state = new URL((started as { url: string }).url).searchParams.get("state")!;
  at.now += 11 * 60_000;
  expect(await accounts.finish(new URLSearchParams({ state, code: "c" }), "marie")).toMatchObject({
    ok: false,
  });
  expect(await token("marie")).toBeUndefined();
});

test("twenty calls at once renew the access once", async () => {
  const { at, service, token, connect } = setUp();
  await connect();
  at.now += 3600_000;
  const calls = await Promise.all(Array.from({ length: 20 }, () => token("marie")));
  expect(new Set(calls)).toEqual(new Set(["a-2"]));
  expect(service.calls).toBe(2);
  // Refused early by the service: renewed, though it had time left. One call later knows it.
  expect(await token("marie", "a-2")).toBe("a-3");
  expect(await token("marie", "a-2")).toBe("a-3");
  expect(service.calls).toBe(3);
});

test("a service that is down loses no account, a refusal does", async () => {
  const { at, service, token, connect } = setUp();
  await connect();
  service.down = true;
  at.now += 3600_000 - 30_000;
  expect(await token("marie")).toBe("a-1");
  at.now += 60_000;
  await expect(token("marie")).rejects.toThrow("http_503");
  service.down = false;
  expect(await token("marie")).toBe("a-2");
  service.refresh = "another";
  at.now += 3600_000;
  expect(await token("marie")).toBeUndefined();
  const { calls } = service;
  expect(await token("marie")).toBeUndefined();
  expect(service.calls).toBe(calls);
});

test("a disconnection during a renewal holds", async () => {
  const { accounts, at, token, connect } = setUp();
  await connect();
  at.now += 3600_000;
  const call = token("marie");
  await new Promise((done) => setTimeout(done, 2));
  accounts.disconnect(APP, "agenda", "marie");
  expect(await call).toBeUndefined();
  expect(await token("marie")).toBeUndefined();
});

test("another client or a new scope asks for the account again", async () => {
  const { vault, token, connect, connector, key } = setUp();
  await connect();
  connector.scopes = [SCOPE, "more"];
  expect(await token("marie")).toBeUndefined();
  connector.scopes = [];
  expect(await token("marie")).toBe("a-1");
  vault.set(key(OAUTH_LABEL, "", "google"), JSON.stringify({ client_id: "h", client_secret: "s" }));
  expect(await token("marie")).toBeUndefined();
});

test("an admin gives a service of their own, whose addresses are checked", async () => {
  const { accounts, vault, key } = setUp({ type: "oauth2", mode: "application" });
  const auth = {
    kind: "oauth2",
    authorize_url: "https://id.example.com/authorize?audience=api",
    token_url: "https://id.example.com/token",
    client_id: "o",
    client_secret: "s",
    client_auth: "body",
  };
  const args = { app: "crm", name: "agenda", url: "https://api.example.com", auth };
  const set = (changed: object) =>
    accounts.admin("admin.connectors.set", APP, { ...args, ...changed }, "eve");
  for (const bad of [
    { url: "https://10.0.0.8" },
    { auth: { ...auth, token_url: "http://id.example.com/token" } },
    { auth: { ...auth, authorize_url: "https://moreau.forgeron.run/" } },
    { auth: { kind: "none" } },
  ])
    expect(await set(bad)).toMatchObject({ ok: false });
  expect(await set({})).toMatchObject({ ok: true });
  const started = await accounts.admin("admin.connectors.connect", APP, args, "eve");
  const url = new URL((started as { value: { url: string } }).value.url);
  const query = new URLSearchParams({ state: url.searchParams.get("state")!, code: "c" });
  expect(await accounts.finish(query, "eve")).toMatchObject({ ok: true, person: "" });
  const shown = await accounts.admin("admin.connectors.list", APP, {}, "eve");
  expect(shown).toMatchObject({
    value: { connectors: [{ connected: true, auth: "oauth2", account: "marie@moreau.fr" }] },
  });
  expect(JSON.stringify(shown)).not.toContain("a-1");
  // Led elsewhere, it forgets the account.
  expect(await set({ url: "https://other.example.com" })).toMatchObject({ ok: true });
  expect(vault.has(key(APP, "", accountKey("agenda")))).toBe(false);
});
