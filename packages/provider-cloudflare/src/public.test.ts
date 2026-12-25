/**
 * The public address of an app, on the cloud's hosts in workerd: what the live version opens
 * answers to anyone, and nothing else does.
 */
import { pbkdf2Sync } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, root } from "../test/bundle.ts";
import { networkOf } from "./address.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, query, route, table, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
import { createWorker } from ${JSON.stringify(join(root, "packages/sdk/src/worker.ts"))};

const site = app({ id: "local.site", name: "Site", modules: ["site"], guests: { signUp: "open", keep: "12 months" }, permissions: { "guests.sign-in": { level: "sensitive", why: "Orders." } } });
const orders = table("orders", {
  row: z.object({ id: z.string(), guest: z.string(), item: z.string() }),
  outside: { guests: { own: "guest" } },
});
const messages = table("messages", {
  row: z.object({ id: z.string(), text: z.string() }),
  outside: { public: { insert: true } },
});
const open = { description: "Open.", access: "read", audience: "public" };
const send = action(
  { name: "site.send", input: z.object({ text: z.string() }), ...open, rateLimit: { per: "caller", max: 2, window: "1h" } },
  async ({ text }, { messages, ids, caller, person }) => {
    await messages.insert({ id: ids.next("m"), text });
    return [caller.kind, caller.id, person.kind];
  },
);
const peek = query(
  { name: "site.peek", input: z.object({}), ...open },
  (_, { messages }) => messages.list(),
);
const forGuests = { description: "Guests.", access: "read", audience: "guests" };
const order = action(
  { name: "site.order", input: z.object({ item: z.string() }), ...forGuests },
  async ({ item }, { orders, ids, caller }) => {
    await orders.insert({ id: ids.next("o"), item });
    return [caller.kind, caller.id];
  },
);
const mine = query(
  { name: "site.mine", input: z.object({}), ...forGuests },
  async (_, { orders }) => (await orders.list()).map((o) => o.item),
);
const invite = action(
  { name: "site.invite", ...open, asApp: "Invites who asks.", rateLimit: { per: "app", max: 9, window: "1h" }, input: z.object({ email: z.string() }) },
  ({ email }, { asApp }) => asApp.guests.invite({ email, path: "/account" }),
);
const share = action(
  { name: "site.share", ...open, asApp: "Links who asks.", rateLimit: { per: "app", max: 9, window: "1h" }, input: z.object({ end: z.string().optional() }) },
  ({ end }, { asApp }) =>
    end === undefined
      ? asApp.guests.link({ to: "/quotes/:id", params: { id: "q é" }, for: "30 days" })
      : asApp.guests.unlink(end),
);
const quote = query(
  { name: "site.quote", input: z.object({}), ...open },
  (_, { caller }) => [caller.kind, caller.link("/quotes/:id").id],
);
const account = route(
  { name: "site.account", method: "GET", path: "/account", ...forGuests },
  () => new Response("yours"),
);
const all = query(
  { name: "site.all", description: "All.", access: "read", input: z.object({}) },
  (_, { messages }) => messages.list(),
);
const feed = route(
  { name: "site.feed", method: "GET", path: "/feed", ...open },
  ({ request }) => new Response(request.headers.get("cookie") ?? "no cookie"),
);
const back = route(
  { name: "site.back", description: "Back.", method: "GET", path: "/back", access: "read" },
  () => new Response("in"),
);
export default createWorker({ definitions: [site, messages, orders, order, mine, invite, share, quote, account, send, peek, all, feed, back] });
`;

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": APP }), SF_DOMAIN: "forgeron.test" },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.site", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "site",
      description: "an app open to anyone",
      app: { id: "local.site", version: "0.1.0" },
      resources: [
        {
          kind: "database",
          name: "main",
          migrations: [
            "CREATE TABLE messages (id TEXT PRIMARY KEY, text TEXT, createdAt TEXT, updatedAt TEXT, createdBy TEXT);",
            "CREATE TABLE orders (id TEXT PRIMARY KEY, guest TEXT, item TEXT, createdAt TEXT, updatedAt TEXT, createdBy TEXT);",
          ],
        },
      ],
      guests: { signUp: "open", keep: "12 months" },
      grants: ["guests.sign-in"],
      address: "acme",
      slug: "site",
    }),
  });
  const org = (method: string, ...args: unknown[]) =>
    worker.fetch("/__test/org?org=acme", {
      method: "POST",
      body: JSON.stringify({ method, args }),
    });
  for (const id of ["local.site", "local.shut"]) await org("installApp", id, {});
  const open = ["site.feed", "site.invite", "site.peek", "site.quote", "site.send", "site.share"];
  await org("openToAnyoneForTest", "local.site", open, [
    "/account",
    "embed:/account",
    "site.mine",
    "site.order",
  ]);
  await worker.fetch("/__test/app-host?host=acme/local.site", {
    method: "POST",
    body: JSON.stringify({ method: "setEmbeds", args: [["https://shop.example"]] }),
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const SITE = "https://site-public-acme.forgeron.test";

const at = (url: string, init: RequestInit = {}, ip = "203.0.113.7") =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": url,
      "cf-connecting-ip": ip,
    },
  });
const post = (name: string, input: unknown, ip?: string, proof?: string) =>
  at(
    `${SITE}/api/${name}`,
    {
      method: "POST",
      body: JSON.stringify(input),
      headers: proof === undefined ? {} : { "x-stackforge-proof": proof },
    },
    ip,
  );
/** The proof of work, as the pages of the SDK find it. */
async function proofFor(name: string, ip?: string): Promise<string> {
  const asked = await post(name, {}, ip);
  expect(asked.status).toBe(428);
  const { error } = (await asked.json()) as { error: { code: string; challenge: string } };
  expect(error.code).toBe("PROOF_REQUIRED");
  const [, max, salt = "", target] = error.challenge.split(".");
  let n = 0;
  while (pbkdf2Sync(String(n), salt, 5000, 32, "sha256").toString("hex") !== target) {
    if (n > Number(max)) throw new Error("no number answers the challenge");
    n++;
  }
  return `${error.challenge}.${n}`;
}
const send = async (text: string, ip?: string) =>
  post("site.send", { text }, ip, await proofFor("site.send", ip));

/** A form of the guests' sign-in, posted by its own page. */
const guestForm = (path: string, fields: Record<string, string>, headers = {}) =>
  at(`${SITE}/_sf/guest${path}`, {
    method: "POST",
    body: new URLSearchParams(fields).toString(),
    headers: { origin: SITE, "content-type": "application/x-www-form-urlencoded", ...headers },
  });
/** The code mailed to `email`, asked for at the public address. */
async function codeFor(email: string): Promise<string> {
  const asked = await guestForm("/code", { email, return: "/account" });
  expect([asked.status, await asked.text()]).toEqual([200, expect.stringContaining(email)]);
  const mails = (await (await worker.fetch("/__test/mail")).json()) as { text: string }[];
  return /: (\d{6})/.exec(mails[0]?.text ?? "")?.[1] ?? "no code";
}
/** The cookie of a guest signed in with a code. */
async function signedIn(email: string): Promise<string> {
  const code = await codeFor(email);
  const opened = await guestForm("/verify", { email, code, return: "/account" });
  expect([opened.status, opened.headers.get("location")]).toEqual([303, "/account"]);
  const set = opened.headers.get("set-cookie") ?? "";
  expect(set).toMatch(/^__Host-sf_guest=.*; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  return set.split(";")[0] ?? "";
}
const asGuest = (cookie: string, name: string, input: unknown, headers = {}) =>
  at(`${SITE}/api/${name}`, {
    method: "POST",
    body: JSON.stringify(input),
    headers: { cookie, ...headers },
  });

describe("a link to one page", () => {
  it("opens that page to who holds it, until it is ended", async () => {
    const ip = "203.0.113.41";
    const share = async (input: object) => {
      const answer = await post("site.share", input, ip, await proofFor("site.share", ip));
      return ((await answer.json()) as { result: { id: string; url: string } }).result;
    };
    const { id, url } = await share({});
    const [page, secret = ""] = url.split("#link=");
    expect(page).toBe(`${SITE}/quotes/q%20%C3%A9`);
    const read = (link?: string) =>
      at(
        `${SITE}/api/site.quote`,
        link === undefined ? {} : { headers: { "x-stackforge-link": link } },
      );
    expect(await (await read(secret)).json()).toMatchObject({ result: ["anyone", "q é"] });
    for (const none of [undefined, "x", `${secret}x`]) expect((await read(none)).status).toBe(401);
    // Nobody says themselves what they hold.
    const forged = await at(`${SITE}/api/site.quote`, {
      headers: {
        "x-stackforge-actor": JSON.stringify({
          ...{ kind: "anyone", id: "v", levels: [] },
          link: { id: "l", page: "/quotes/:id", params: { id: "q2" } },
        }),
      },
    });
    expect(forged.status).toBe(401);
    expect(await share({ end: id })).toBe(true);
    expect((await read(secret)).status).toBe(401);
  });
});

describe("the guests of an app", () => {
  it("sign in with a code by mail, and find their own rows alone", async () => {
    const ada = await signedIn("ada@example.com");
    const bob = await signedIn("bob@example.com");
    const ordered = await asGuest(ada, "site.order", { item: "chair" });
    expect(await ordered.json()).toMatchObject({
      result: ["guest", expect.stringMatching(/^gst_[0-9A-Z]{26}$/)],
    });
    await asGuest(bob, "site.order", { item: "desk" });
    expect(await (await asGuest(ada, "site.mine", {})).json()).toMatchObject({ result: ["chair"] });
    expect(await (await asGuest(bob, "site.mine", {})).json()).toMatchObject({ result: ["desk"] });
    // What is open to anyone is open to them, without the proof of work.
    expect((await asGuest(ada, "site.peek", {})).status).toBe(403);
    expect((await asGuest(ada, "site.all", {})).status).toBe(404);
    expect(await (await at(`${SITE}/account`, { headers: { cookie: ada } })).text()).toBe("yours");
    await guestForm("/sign-out", {}, { cookie: ada });
    expect((await asGuest(ada, "site.mine", {})).status).toBe(401);
  });

  it("sign in inside the sites an admin listed, with a session of that site alone", async () => {
    const page = await at(`${SITE}/_sf/guest`);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self' https://shop.example;",
    );
    expect(page.headers.get("x-frame-options")).toBeNull();
    const email = "di@example.com";
    const code = await codeFor(email);
    const frame = { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" };
    const opened = await guestForm("/verify", { email, code, return: "/account" }, frame);
    const set = opened.headers.get("set-cookie") ?? "";
    expect(set).toContain("; Secure; HttpOnly; SameSite=None; Partitioned;");
    const cookie = set.split(";")[0] ?? "";
    expect((await asGuest(cookie, "site.mine", {})).status).toBe(200);
    // The site around the frame does not use that session.
    const around = { "sec-fetch-site": "cross-site", origin: "https://shop.example" };
    expect((await asGuest(cookie, "site.order", { item: "x" }, around)).status).toBe(403);
  });

  it("are invited by a mail that leads to a page and gives no right", async () => {
    const ip = "203.0.113.40";
    const asked = await post(
      "site.invite",
      { email: "cy@example.com" },
      ip,
      await proofFor("site.invite", ip),
    );
    expect([asked.status, await asked.json()]).toMatchObject([
      200,
      { result: { id: expect.stringMatching(/^gst_/) } },
    ]);
    const mails = (await (await worker.fetch("/__test/mail")).json()) as {
      to: string;
      text: string;
    }[];
    expect(mails).toMatchObject([{ org: "acme", to: "cy@example.com" }]);
    expect(mails[0]?.text).toContain(`${SITE}/account\n`);
  });

  it("are asked to sign in, and nobody else's page does it for them", async () => {
    const sent = await at(`${SITE}/account?a=1`);
    expect([sent.status, sent.headers.get("location")]).toEqual([
      302,
      "/_sf/guest?return=%2Faccount%3Fa%3D1",
    ]);
    const page = await at(`${SITE}/_sf/guest?return=//evil.test`);
    expect([page.status, await page.text()]).toEqual([
      200,
      expect.stringContaining('name="return" value="/"'),
    ]);
    expect((await post("site.mine", {})).status).toBe(401);
    const other = { origin: "https://evil-acme.forgeron.test" };
    expect((await guestForm("/code", { email: "ada@example.com" }, other)).status).toBe(403);
    const ada = await signedIn("ada@example.com");
    const forged = await asGuest(
      ada,
      "site.order",
      { item: "x" },
      { "sec-fetch-site": "same-site" },
    );
    expect(forged.status).toBe(403);
    const wrong = await guestForm("/verify", { email: "ada@example.com", code: "nope" });
    expect([wrong.status, wrong.headers.get("set-cookie")]).toEqual([400, null]);
  });
});

describe("the public address of an app", () => {
  it("answers what is open, to a visitor the app can count but not name", async () => {
    const first = (await (await send("Hello")).json()) as { result: string[] };
    expect(first.result).toEqual(["anyone", expect.stringMatching(/^v_[0-9a-f]{16}$/), "none"]);
    const other = (await (await send("Hello", "203.0.113.8")).json()) as { result: string[] };
    expect(other.result[1]).not.toBe(first.result[1]);
    expect((await send("Again")).status).toBe(200);
    const over = await send("Too many");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("runs an action for a proof of work, good once and for that action", async () => {
    const ip = "203.0.113.30";
    const other = await proofFor("site.peek", ip);
    expect((await post("site.send", { text: "Hi" }, ip, other)).status).toBe(428);
    const proof = await proofFor("site.send", ip);
    const wrong = proof.replace(/\d+$/, (n) => String(Number(n) + 1));
    expect((await post("site.send", { text: "Hi" }, ip, wrong)).status).toBe(428);
    expect((await post("site.send", { text: "Hi" }, ip, proof)).status).toBe(200);
    expect((await post("site.send", { text: "Hi" }, ip, proof)).status).toBe(428);
  });

  it("answers 404 for the rest, and keeps tables shut", async () => {
    for (const path of [
      "/back",
      "/api/site.all",
      "/api/site.none",
      "/mcp",
      "/cli",
      "/_sf/launcher",
      "/_sf/session?code=x",
      "/_sf/hooks/x",
      "/__stackforge/health",
      "/",
    ])
      expect([path, (await at(`${SITE}${path}`)).status]).toEqual([path, 404]);
    expect((await at(`${SITE}/api/site.peek`)).status).toBe(403);
    expect((await at("https://shut-public-acme.forgeron.test/feed")).status).toBe(404);
    // The members' address asks to sign in, as before.
    expect((await at("https://site-acme.forgeron.test/feed")).status).toBe(401);
  });

  it("gives the app no session, whatever the browser sends, and takes 1 MiB at most", async () => {
    const forged = await at(`${SITE}/feed`, {
      headers: {
        cookie: "__Host-sf_app=x; theme=dark",
        "x-stackforge-actor": '{"kind":"user","id":"eve","levels":["read"]}',
      },
    });
    expect(await forged.text()).toBe("theme=dark");
    expect((await post("site.send", { text: "x".repeat(1 << 20) })).status).toBe(413);
  });

  it("is closed by an admin with no visit a day, and the app goes on", async () => {
    const visits = (limit: number | null) =>
      worker.fetch("/__test/app-host?host=acme/local.site", {
        method: "POST",
        body: JSON.stringify({ method: "setQuota", args: ["visits", limit] }),
      });
    await visits(0);
    expect((await at(`${SITE}/feed`, {}, "203.0.113.20")).status).toBe(404);
    await visits(1);
    // Those of the tests above count too.
    expect((await at(`${SITE}/feed`, {}, "203.0.113.20")).status).toBe(429);
    await visits(null);
    expect((await at(`${SITE}/feed`, {}, "203.0.113.20")).status).toBe(200);
  });

  it("answers nothing while the app is paused", async () => {
    const pause = (stop: unknown) =>
      worker.fetch("/__test/app-host?host=acme/local.site", {
        method: "POST",
        body: JSON.stringify({ method: "pause", args: [stop, "send"] }),
      });
    await pause({ since: "2026-12-20T00:00:00Z", message: "Site is paused." });
    const refused = await at(`${SITE}/feed`);
    expect([refused.status, await refused.json()]).toMatchObject([
      503,
      { error: { code: "UNAVAILABLE" } },
    ]);
    await pause(null);
    expect((await at(`${SITE}/feed`)).status).toBe(200);
  });
});

it("takes a /64 of IPv6 for one network", () => {
  expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
  expect(networkOf("2001:DB8:0:12::1")).toBe("2001:db8:0:12");
  expect(networkOf("2001:db8:0:0012:aaaa:1:2:3")).toBe("2001:db8:0:12");
  expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0");
});
