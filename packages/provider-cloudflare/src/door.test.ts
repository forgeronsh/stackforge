import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create, get } from "../test/authenticator.ts";
import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const hello = join(root, "examples/hello");
let worker: Workerd;

/** The app of hello, with a workflow that asks for a yes. */
const SPEND = `
import { action, app, workflow, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const hello = app({
  id: "local.hello",
  name: "Hello",
  modules: ["greetings", "spend"],
  interfaces: ["web", "api", "mcp", "cli"],
  permissions: { "jobs.background": { level: "sensitive", why: "Wait for a yes." } },
});
const asked = z.object({ to: z.array(z.string()), title: z.string(), within: z.string().optional() });
export const spend = workflow(
  { name: "spend", input: asked },
  async ({ to, title, within }, { step }) => {
    await step.approval("chief", {
      to: to.map((person) => ({ person })),
      title,
      show: { Amount: "420 EUR" },
      link: "/spend/1",
      need: to.length > 1 ? 2 : 1,
      ...(within === undefined ? {} : { within }),
    });
  },
);
export const ask = action(
  { name: "spend.ask", description: "Asks for a yes.", access: "write", input: asked },
  (input, { workflows }) => workflows.start(spend, input),
);
`;

beforeAll(async () => {
  const files = [
    ...readdirSync(join(hello, "modules"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("/ui/"))
      .map((f) => join(hello, "modules", f)),
  ];
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf([...files, "sf-spend"]), "sf-spend": SPEND }),
      SF_DOMAIN: "forgeron.test",
      SF_BACKUP_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    },
    loaders: ["LOADER"],
  });
  const migrations = readdirSync(join(hello, "migrations"))
    .sort()
    .map((f) => readFileSync(join(hello, "migrations", f), "utf8"));
  // The App Host of hello in the Organization acme, as installing it would make it.
  await worker.fetch("/__test/open?host=acme/local.hello", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "hello",
      description: "hello behind the front door",
      app: { id: "local.hello", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main", migrations },
        { kind: "job", name: "spend" },
      ],
      grants: ["notifications.in-app", "email.send", "jobs.background"],
    }),
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

/** A request to an address of the front door, redirects not followed. */
const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

const APP = "https://hello-acme.forgeron.test";
const SIGN_IN = "https://acme.forgeron.test";

describe("the front door of an Organization", () => {
  it("signs a person into an app by the handshake, and keeps everyone else out", async () => {
    await org("installApp", "local.hello", {});
    const eve = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
    await org("addToTeam", eve, "admin");
    const { token: orgToken } = (await org("startSession", eve, "passkey")) as { token: string };

    // Not signed in: a page goes to the sign-in address, an API call is told why.
    const page = await at(`${APP}/greetings?x=1`, { headers: { accept: "text/html" } });
    expect(page.status).toBe(302);
    const handoff = new URL(page.headers.get("location") ?? "");
    expect(`${handoff.origin}${handoff.pathname}`).toBe(`${SIGN_IN}/`);
    expect(handoff.searchParams.get("return")).toBe("/greetings?x=1");
    const say = (cookie?: string) =>
      at(`${APP}/api/greetings.sayHello`, {
        method: "POST",
        body: JSON.stringify({ name: "Bob" }),
        ...(cookie === undefined ? {} : { cookie }),
      });
    expect((await say()).status).toBe(401);

    // Without the Organization session, the sign-in address asks who you are.
    const asked = await at(handoff.toString());
    expect(asked.status).toBe(200);
    expect(await asked.text()).toContain("Sign in to acme");
    const coded = await at(handoff.toString(), { cookie: `__Host-sf_org=${orgToken}` });
    expect(coded.status).toBe(302);
    const session = new URL(coded.headers.get("location") ?? "");
    expect(`${session.origin}${session.pathname}`).toBe(`${APP}/_sf/session`);

    const traded = await at(session.toString());
    expect(traded.status).toBe(302);
    expect(traded.headers.get("location")).toBe("/greetings?x=1");
    const set = traded.headers.get("set-cookie") ?? "";
    expect(set).toMatch(
      /^__Host-sf_session=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/,
    );
    const appCookie = set.split(";")[0] ?? "";
    // The code is used once.
    expect((await at(session.toString())).status).toBe(401);

    const said = await say(`theme=dark; ${appCookie}`);
    expect(said.status).toBe(200);
    expect(await said.json()).toMatchObject({ ok: true, result: { message: "Hello, Bob!" } });
    // The app's cookie opens no other address, the Organization's opens no app.
    expect((await say(`__Host-sf_session=${orgToken}`)).status).toBe(401);

    // Signing out of the Organization ends the app session too.
    await org("endSession", { token: orgToken });
    expect((await say(appCookie)).status).toBe(401);
  });

  it("takes a session's write from the app's own pages only", async () => {
    await org("installApp", "local.hello", {});
    const kim = (await org("addPerson", { name: "Kim", email: "kim@acme.test" })) as string;
    await org("addToTeam", kim, "admin");
    const { token } = (await org("startSession", kim, "passkey")) as { token: string };
    const coded = await at(`${SIGN_IN}/?app=hello&return=/`, {
      cookie: `__Host-sf_org=${token}`,
    });
    const cookie = setCookie(await at(coded.headers.get("location") ?? ""));
    const write = async (headers: Record<string, string>, method = "POST") =>
      (
        await at(`${APP}/api/greetings.sayHello`, {
          method,
          body: JSON.stringify({ name: "Bob" }),
          headers,
          cookie,
        })
      ).status;

    // What a browser says of the page that asks.
    const other = "https://hello-globex.forgeron.test";
    expect(await write({ "sec-fetch-site": "same-site", origin: other })).toBe(403);
    expect(await write({ "sec-fetch-site": "cross-site", origin: "https://evil.test" })).toBe(403);
    expect(await write({ "sec-fetch-site": "same-site", origin: other }, "PUT")).toBe(403);
    // A browser without that header still names the page's address, or `null`.
    expect(await write({ origin: other })).toBe(403);
    expect(await write({ origin: "null" })).toBe(403);
    // The app's own pages, and a client that is no browser.
    expect(await write({ "sec-fetch-site": "same-origin", origin: APP })).toBe(200);
    expect(await write({ origin: APP })).toBe(200);
    expect(await write({})).toBe(200);
    // Following a link from elsewhere still opens the app.
    const read = await at(`${APP}/api/greetings.list`, {
      headers: { "sec-fetch-site": "same-site" },
      cookie,
    });
    expect(read.status).toBe(200);
  });

  it("lets a person connect an account of theirs to an app, and nobody else's", async () => {
    await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
    await org("installApp", "local.hello", {});
    const agenda = {
      name: "agenda",
      type: "google",
      mode: "delegated",
      scopes: ["https://www.googleapis.com/auth/calendar"],
      why: "Books the visits.",
    };
    await org("declareForTest", "local.hello", [agenda]);
    const open = async (name: string) => {
      const id = (await org("addPerson", { name, email: `${name}@acme.test` })) as string;
      await org("addToTeam", id, "admin");
      const { token } = (await org("startSession", id, "passkey")) as { token: string };
      const orgCookie = `__Host-sf_org=${token}`;
      const coded = await at(`${SIGN_IN}/?app=hello&return=/`, { cookie: orgCookie });
      const cookie = setCookie(await at(coded.headers.get("location") ?? ""));
      return { id, orgCookie, cookie };
    };
    const [lea, max] = [await open("lea"), await open("max")];
    const start = () => at(`${APP}/_sf/connect/agenda?return=/greetings`, { cookie: lea.cookie });

    // Nothing to connect to until an admin gave the Organization's client.
    expect((await start()).status).toBe(409);
    const admin = (op: string, args: unknown) => org("admin", op, args, lea.id, "local.admin");
    await admin("admin.oauth.set", { provider: "google", client_id: "g", client_secret: "s-9" });
    const clients = await admin("admin.oauth.list", {});
    expect(clients).toMatchObject({
      value: {
        callback_url: `${SIGN_IN}/_sf/connect/callback`,
        clients: [{ provider: "google", client_id: "g" }],
      },
    });
    expect(JSON.stringify(clients)).not.toContain("s-9");

    const back = async (cookie: string) => {
      const to = new URL((await start()).headers.get("location") ?? "");
      expect(to.origin).toBe("https://accounts.google.com");
      expect(to.searchParams.get("redirect_uri")).toBe(`${SIGN_IN}/_sf/connect/callback`);
      const query = new URLSearchParams({ state: to.searchParams.get("state") ?? "", code: "c" });
      return at(`${SIGN_IN}/_sf/connect/callback?${query}`, { cookie });
    };
    // Someone led to say yes in Lea's place connects nothing.
    expect((await back(max.orgCookie)).status).toBe(400);
    expect(await org("connectionOf", "local.hello", "agenda", lea.id)).toMatchObject({
      result: null,
    });
    const done = await back(lea.orgCookie);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe(`${APP}/greetings`);
    const connection = (person: string) => org("connectionOf", "local.hello", "agenda", person);
    expect(await connection(lea.id)).toMatchObject({
      result: { url: "https://www.googleapis.com", auth: { kind: "bearer" } },
    });
    expect(await connection(max.id)).toMatchObject({ result: null });
    expect(await org("accountsOf", lea.id)).toMatchObject([{ app: "hello", connected: true }]);
    expect(await org("disconnectOwn", lea.id, "hello", "agenda")).toBe(true);
    expect(await connection(lea.id)).toMatchObject({ result: null });
  });

  it("answers a tab icon to a signed-out browser, at the sign-in and at an app's address", async () => {
    for (const url of [`${SIGN_IN}/favicon.ico`, `${APP}/favicon.ico`, `${SIGN_IN}/_sf/org-icon`]) {
      const reply = await at(url);
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toBe("image/svg+xml");
    }
  });

  it("goes back only to a path of the same address, and serves nothing elsewhere", async () => {
    const eve = (await org("addPerson", { name: "Eve2", email: "eve2@acme.test" })) as string;
    const { token } = (await org("startSession", eve, "passkey")) as { token: string };
    for (const elsewhere of ["//evil.test/x", "/%09/evil.test/x", "/%0A/evil.test/x"]) {
      const coded = await at(`${SIGN_IN}/?app=hello&return=${elsewhere}`, {
        cookie: `__Host-sf_org=${token}`,
      });
      expect(new URL(coded.headers.get("location") ?? "").searchParams.get("return")).toBe("/");
    }
    expect((await at("https://nope-acme.forgeron.test/")).status).toBe(404);
    expect((await at("https://hello.acme.other.test/")).status).toBe(404);
    expect((await at(`${SIGN_IN}/?app=nope`, { cookie: `__Host-sf_org=${token}` })).status).toBe(
      404,
    );
  });

  it("serves an app cleared for the Organization's root there, around the sign-in", async () => {
    await org("installApp", "local.hello", {});
    await org("openAtForTest", "local.hello", ["/"]);
    const ada = (await org("addPerson", { name: "Ada", email: "ada-root@acme.test" })) as string;
    await org("addToTeam", ada, "admin");
    const { token } = (await org("startSession", ada, "passkey")) as { token: string };
    const orgCookie = `__Host-sf_org=${token}`;

    // Its own address sends a page to the Organization's.
    const moved = await at(`${APP}/greetings?x=1`, { headers: { accept: "text/html" } });
    expect(moved.headers.get("location")).toBe(`${SIGN_IN}/greetings?x=1`);

    // At the root, the handshake happens on this one address.
    const page = await at(`${SIGN_IN}/greetings`, { headers: { accept: "text/html" } });
    const handoff = new URL(page.headers.get("location") ?? "");
    expect(`${handoff.origin}${handoff.pathname}`).toBe(`${SIGN_IN}/`);
    expect(handoff.searchParams.get("app")).toBe("hello");
    // Signed out, the sign-in page stays the sign-in's.
    expect(await (await at(handoff.toString())).text()).toContain("Sign in to acme");
    const coded = await at(handoff.toString(), { cookie: orgCookie });
    const session = new URL(coded.headers.get("location") ?? "");
    expect(`${session.origin}${session.pathname}`).toBe(`${SIGN_IN}/_sf/session`);
    const traded = await at(session.toString(), { cookie: orgCookie });
    expect(traded.headers.get("location")).toBe("/greetings");
    const appCookie = setCookie(traded);

    const said = await at(`${SIGN_IN}/api/greetings.sayHello`, {
      method: "POST",
      body: JSON.stringify({ name: "Bob" }),
      cookie: `${orgCookie}; ${appCookie}`,
    });
    expect(await said.json()).toMatchObject({ ok: true, result: { message: "Hello, Bob!" } });
    // The shared bar's data and, at the root (the hub), the person's account.
    const cookie = `${orgCookie}; ${appCookie}`;
    const launcher = (await (await at(`${SIGN_IN}/_sf/launcher`, { cookie })).json()) as Record<
      string,
      unknown
    >;
    expect(launcher).toMatchObject({
      organization: { name: "acme" },
      person: { id: ada, email: "ada-root@acme.test" },
      current: "hello",
      hub: `${SIGN_IN}/`,
      account: `${SIGN_IN}/account`,
      signOut: "/_sf/sign-out",
    });
    const other = (await org("startSession", ada, "passkey")) as { session: string };
    const account = (await (await at(`${SIGN_IN}/_sf/account`, { cookie })).json()) as {
      sessions: { id: string; current: boolean }[];
    };
    expect(account.sessions.map((s) => s.current).sort()).toEqual([false, true]);
    const signOut = `${SIGN_IN}/_sf/account/sessions/${other.session}/sign-out`;
    expect((await at(signOut, { method: "POST", cookie })).status).toBe(403);
    const ended = await at(signOut, {
      method: "POST",
      cookie,
      headers: { "x-stackforge-request": "1" },
    });
    expect(await ended.json()).toEqual({ ok: true });
    const after = (await (await at(`${SIGN_IN}/_sf/account`, { cookie })).json()) as {
      sessions: unknown[];
    };
    expect(after.sessions).toHaveLength(1);

    // The sign-in's own paths are still the sign-in's.
    expect(await (await at(`${SIGN_IN}/signed-out`)).text()).toContain("signed out");
    await org("openAtForTest", "local.hello", []);
    // An app that is not the hub has no account.
    expect((await at(`${APP}/_sf/account`, { cookie: appCookie })).status).not.toBe(200);
  });

  it("serves an app cleared for a path of the Organization's address under it", async () => {
    await org("installApp", "local.hello", {});
    await org("openAtForTest", "local.hello", ["/hello"]);
    const ada = (await org("addPerson", { name: "Ada", email: "ada-path@acme.test" })) as string;
    await org("addToTeam", ada, "admin");
    const { token } = (await org("startSession", ada, "passkey")) as { token: string };
    const orgCookie = `__Host-sf_org=${token}`;

    expect(
      (await at(`${APP}/greetings`, { headers: { accept: "text/html" } })).headers.get("location"),
    ).toBe(`${SIGN_IN}/hello/greetings`);
    expect((await at(`${SIGN_IN}/hello`)).headers.get("location")).toBe("/hello/");
    const page = await at(`${SIGN_IN}/hello/greetings`, { headers: { accept: "text/html" } });
    const handoff = new URL(page.headers.get("location") ?? "");
    expect(handoff.searchParams.get("return")).toBe("/hello/greetings");
    const coded = await at(handoff.toString(), { cookie: orgCookie });
    const session = new URL(coded.headers.get("location") ?? "");
    expect(`${session.origin}${session.pathname}`).toBe(`${SIGN_IN}/hello/_sf/session`);
    const traded = await at(session.toString());
    expect(traded.headers.get("location")).toBe("/hello/greetings");
    // Its own cookie, beside the root app's.
    const appCookie = setCookie(traded);
    expect(appCookie).toMatch(/^__Host-sf_session_hello=/);

    const said = await at(`${SIGN_IN}/hello/api/greetings.sayHello`, {
      method: "POST",
      body: JSON.stringify({ name: "Bob" }),
      cookie: `${orgCookie}; ${appCookie}`,
    });
    expect(await said.json()).toMatchObject({ ok: true, result: { message: "Hello, Bob!" } });
    // The root is not its: without an app there, the sign-in answers, and refuses.
    expect((await at(`${SIGN_IN}/api/greetings.sayHello`, { method: "POST" })).status).toBe(403);
    await org("openAtForTest", "local.hello", []);
  });

  it("opens the default app at the Organization's address, when an admin picks one", async () => {
    await org("installApp", "local.hello", {});
    await org("openAtForTest", "local.hello", []);
    // Not live apps and unknown ones are refused; the hub (null) is always accepted.
    expect(await org("setDefaultApp", "nope")).toBe(false);
    expect(await org("setDefaultApp", "hello")).toBe(true);
    const there = await at(`${SIGN_IN}/`);
    const to = new URL(there.headers.get("location") ?? "");
    expect(`${to.origin}${to.pathname}`).toBe(`${SIGN_IN}/`);
    expect(to.searchParams.get("app")).toBe("hello");
    expect(to.searchParams.get("return")).toBe("/");
    expect(await org("setDefaultApp", null)).toBe(true);
    expect((await at(`${SIGN_IN}/`)).status).toBe(200);
  });

  it("lets an app read the Organization's directory for a person's own ops", async () => {
    const app = async (method: string, ...args: unknown[]) =>
      (
        (await (
          await worker.fetch("/__test/app-host?host=acme/local.hello", {
            method: "POST",
            body: JSON.stringify({ method, args }),
          })
        ).json()) as { result: unknown }
      ).result;
    const person = (await org("addPerson", { name: "Nora", email: "nora@acme.test" })) as string;
    const { ticket } = (await app(
      "issueRequestTicket",
      {
        kind: "user",
        person,
        session: "ses_0123456789ABCDEFGHJKMNPQRS",
        access: [],
        assurance: { method: "passkey", at: Math.floor(Date.now() / 1000) },
      },
      "req-directory",
    )) as { ticket: string };
    const call = (op: string, args: unknown) =>
      app("call", { op, resource: null, args, ctx: { request_id: "r", ticket } });
    // The person is listed by the Org Host, so their own ops answer.
    const reply = await call("person.preferences.get", {});
    expect(JSON.stringify(reply)).toContain('"ok":true');
    // What the app sends a person waits in their inbox, read from any address of theirs.
    const notify = (to: string, title: string) =>
      call("notification.send", { person: to, title, link: "/greetings", by: person, tag: "hi" });
    expect(await notify(person, "First")).toMatchObject({
      ok: true,
      result: { status: "delivered" },
    });
    expect(await notify(person, "Second")).toMatchObject({ ok: true });
    expect(await notify("per_0123456789ABCDEFGHJKMNPQRS", "Nobody")).toMatchObject({
      ok: false,
      error: { kind: "precondition_failed" },
    });
    const other = (await org("addPerson", { name: "Omar", email: "omar@acme.test" })) as string;
    expect(await notify(other, "For Omar")).toMatchObject({ ok: true });
    // Until the app is one they may open, it shows nothing there.
    expect(await org("inboxOf", person, null)).toMatchObject({ unread: 0, entries: [] });
    await org("installApp", "local.hello", {});
    await org("addToTeam", person, "admin");
    await org("addToTeam", other, "admin");
    const { token } = (await org("startSession", person, "passkey")) as { token: string };
    const coded = await at(`${SIGN_IN}/?app=hello&return=/`, { cookie: `__Host-sf_org=${token}` });
    const cookie = setCookie(await at(coded.headers.get("location") ?? ""));
    const inbox = async (query = "") =>
      (await (await at(`${APP}/_sf/notifications${query}`, { cookie })).json()) as {
        unread: number;
        notifications: { id: string; title: string; read: boolean }[];
        next: string | null;
      };
    const first = await inbox();
    expect(first).toMatchObject({
      unread: 2,
      notifications: [
        {
          title: "Second",
          app: "hello",
          url: `${APP}/greetings`,
          read: false,
          by: { id: person, name: "Nora" },
          tag: "hi",
        },
        { title: "First" },
      ],
      next: null,
    });
    const second = first.notifications[0]!.id;
    expect((await inbox(`?before=${second}`)).notifications.map((n) => n.title)).toEqual(["First"]);
    const mark = async (what: string, headers = { "x-stackforge-request": "1" } as object) =>
      (
        await at(`${APP}/_sf/notifications/${what}`, {
          method: "POST",
          cookie,
          headers: headers as Record<string, string>,
        })
      ).status;
    expect(await mark(`${second}/read`, {})).toBe(403);
    expect(await mark(`${second}/read`)).toBe(200);
    expect(await inbox()).toMatchObject({ unread: 1, notifications: [{ read: true }, {}] });
    expect(await mark(`${second}/unread`)).toBe(200);
    expect((await inbox()).unread).toBe(2);
    expect(await mark(`${second}/read`)).toBe(200);
    const theirs = (await org("inboxOf", other, null)) as { entries: { id: string }[] };
    expect(await mark(`${theirs.entries[0]!.id}/read`)).toBe(404);
    expect(await mark(`${theirs.entries[0]!.id}/unread`)).toBe(404);
    expect(await mark("read-all")).toBe(200);
    expect((await inbox()).unread).toBe(0);
    expect((await at(`${APP}/_sf/notifications`)).status).toBe(401);
    // A mail that says the same as a notification waits for it to be read, as each one chose.
    const told = async (name: string, wait = true) => {
      const message = `msg_${name}`;
      await call("notification.send", { person, title: name, tag: "late", message });
      return async () =>
        (
          (await call("email.send", {
            to: [{ person }],
            subject: name,
            text: "Late.",
            tag: "late",
            message: { id: message, at: new Date().toISOString(), wait },
          })) as { result: { status: string; retry_at?: string } }
        ).result;
    };
    const mail = await told("a");
    const held = await mail();
    expect(held.status).toBe("held");
    expect(Date.parse(held.retry_at ?? "")).toBeGreaterThan(Date.now() + 200_000);
    expect(await mark("read-all")).toBe(200);
    expect((await mail()).status).toBe("skipped");
    expect((await (await told("b", false))()).status).toBe("captured");
    expect(await mark("mail/never")).toBe(200);
    expect(await mark("mail/now?app=hello&message=late")).toBe(200);
    expect((await (await told("c"))()).status).toBe("captured");
    expect(await mark("mail/later")).toBe(404);
    expect(await mark("mail/now?app=nowhere")).toBe(404);
    // An admin decides over them.
    await org("chooseMail", null, { app: "hello", message: null, mail: "never" });
    expect((await (await told("d"))()).status).toBe("skipped");
    const choices = await (await at(`${APP}/_sf/notifications/mail`, { cookie })).json();
    expect(choices).toEqual({
      choices: [
        { app: "hello", message: null, mail: "never", imposed: true },
        { app: null, message: null, mail: "never", imposed: false },
        { app: "hello", message: "late", mail: "now", imposed: false },
      ],
      messages: [{ app: "hello", message: "late" }],
    });
    // A person it does not list is unknown.
    const { ticket: ghost } = (await app(
      "issueRequestTicket",
      {
        kind: "user",
        person: "per_0123456789ABCDEFGHJKMNPQRS",
        session: "ses_0123456789ABCDEFGHJKMNPQRS",
        access: [],
        assurance: { method: "passkey", at: Math.floor(Date.now() / 1000) },
      },
      "req-ghost",
    )) as { ticket: string };
    expect(
      await app("call", {
        op: "person.preferences.get",
        resource: null,
        args: {},
        ctx: { request_id: "r", ticket: ghost },
      }),
    ).toMatchObject({ ok: false, error: { kind: "person_unknown" } });
  });

  it("lists what waits for a person across their apps, and takes their answer", async () => {
    await org("installApp", "local.hello", {});
    const joins = async (name: string, team: string | null) => {
      const email = `${name.toLowerCase()}@wait.test`;
      const id = (await org("addPerson", { name, email })) as string;
      if (team !== null) await org("addToTeam", id, team);
      const { token } = (await org("startSession", id, "passkey")) as { token: string };
      const there = `${SIGN_IN}/?app=hello&return=/`;
      const coded = await at(there, { cookie: `__Host-sf_org=${token}` });
      return { id, cookie: setCookie(await at(coded.headers.get("location") ?? "")) };
    };
    const [rita, sam, tom] = [
      await joins("Rita", "admin"),
      await joins("Sam", "admin"),
      await joins("Tom", null),
    ];
    const page = { "x-stackforge-request": "1" };
    const post = (path: string, cookie: string, body: unknown, headers: object = page) =>
      at(`${APP}${path}`, {
        method: "POST",
        cookie,
        headers: headers as Record<string, string>,
        body: JSON.stringify(body),
      });
    const ask = async (input: object) =>
      expect((await post("/api/spend.ask", rita.cookie, input)).status).toBe(200);
    type Waits = { title: string; run: string; step: string };
    const waits = async (cookie: string) =>
      ((await (await at(`${APP}/_sf/waiting`, { cookie })).json()) as { waiting: Waits[] }).waiting;

    const everyone = [rita.id, sam.id, tom.id];
    await ask({ to: everyone, title: "No hurry" });
    await expect.poll(async () => (await waits(sam.cookie)).length, { timeout: 5000 }).toBe(1);
    await ask({ to: [sam.id], title: "Today", within: "1h" });
    await expect.poll(async () => (await waits(sam.cookie)).length, { timeout: 5000 }).toBe(2);
    const [today, later] = await waits(sam.cookie);
    expect(today).toMatchObject({ title: "Today", until: expect.any(Number), need: 1 });
    expect(later).toMatchObject({
      app: "hello",
      title: "No hurry",
      workflow: "spend",
      show: { Amount: "420 EUR" },
      url: `${APP}/spend/1`,
      by: { id: rita.id, name: "Rita" },
      until: null,
      need: 2,
      approved: 0,
    });
    // Not who started it, nor someone who may not open the app.
    expect(await waits(rita.cookie)).toEqual([]);
    expect(await waits(tom.cookie)).toEqual([]);
    expect((await at(`${APP}/_sf/waiting`)).status).toBe(401);

    const yes = { run: later!.run, step: later!.step, approved: true, comment: "Fine." };
    const answer = async (cookie: string, body: object = yes, headers?: object) =>
      (await post("/_sf/waiting/hello", cookie, body, headers)).status;
    expect(await answer(sam.cookie, yes, {})).toBe(403);
    expect(await answer(sam.cookie, { ...yes, approved: "yes" })).toBe(400);
    expect(await answer(rita.cookie)).toBe(403);
    expect(await answer(tom.cookie)).toBe(404);
    expect((await post("/_sf/waiting/other", sam.cookie, yes)).status).toBe(404);
    const said = await post("/_sf/waiting/hello", sam.cookie, yes);
    expect(await said.json()).toEqual({ ok: true, status: "open", missing: 1 });
    expect(await answer(sam.cookie)).toBe(409);
    expect((await waits(sam.cookie)).map((w) => w.title)).toEqual(["Today"]);
  }, 20_000);
});

/** The `name=value` a response sets, to send back. */
const setCookie = (response: Response): string =>
  (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

const form = (path: string, fields: Record<string, string>, cookie?: string, origin = SIGN_IN) =>
  at(`${SIGN_IN}${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    ...(cookie === undefined ? {} : { cookie }),
  });

const call = (path: string, body: unknown, cookie?: string) =>
  at(`${SIGN_IN}${path}`, {
    method: "POST",
    headers: { origin: SIGN_IN, "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(cookie === undefined ? {} : { cookie }),
  });

const mails = async () =>
  (await (await worker.fetch("/__test/mail")).json()) as {
    org: string;
    to: string;
    subject: string;
    text: string;
  }[];

const codeIn = (text: string) => /: (\d{6})\n/.exec(text)?.[1] ?? "";

describe("the sign-in address", () => {
  it("signs a member in with a code by mail, and tells nobody who is a member", async () => {
    await org("installApp", "local.hello", {});
    await org("addPerson", { name: "Mia", email: "mia@acme.test" });
    const first = await at(`${SIGN_IN}/?app=hello&return=/x`);
    expect(first.status).toBe(200);
    const csp = first.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");

    // Another site cannot post the form.
    expect(
      (await form("/code", { email: "mia@acme.test" }, undefined, "https://evil.test")).status,
    ).toBe(403);

    // A stranger and a member see the same page; only the member gets a mail.
    const stranger = await form("/code", { email: "who@else.test", app: "hello", return: "/x" });
    const member = await form("/code", { email: " Mia@acme.test ", app: "hello", return: "/x" });
    expect(stranger.status).toBe(200);
    expect(member.status).toBe(200);
    const plain = (html: string, email: string) =>
      html.replaceAll(email, "").replace(/nonce-?="?[0-9a-f]+"?/g, "");
    expect(plain(await stranger.text(), "who@else.test")).toBe(
      plain(await member.text(), "mia@acme.test"),
    );
    const sent = await mails();
    expect(sent.map((m) => [m.org, m.to])).toEqual([["acme", "mia@acme.test"]]);
    const code = codeIn(sent[0]?.text ?? "");
    expect(code).toMatch(/^\d{6}$/);

    const wrong = await form("/verify", {
      email: "mia@acme.test",
      code: code === "000000" ? "111111" : "000000",
      app: "hello",
      return: "/x",
    });
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get("set-cookie")).toBeNull();

    // Right: the Organization session is set, and a passkey is offered before going on.
    const right = await form("/verify", {
      email: "mia@acme.test",
      code,
      app: "hello",
      return: "/x",
    });
    expect(right.status).toBe(200);
    expect(right.headers.get("set-cookie") ?? "").toMatch(
      /^__Host-sf_org=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/,
    );
    expect(await right.text()).toContain("Add a passkey");
    const orgCookie = setCookie(right);
    // Used once.
    expect((await form("/verify", { email: "mia@acme.test", code })).status).toBe(400);

    // Then the handshake goes on to the app.
    const handed = await at(`${SIGN_IN}/?app=hello&return=/x`, { cookie: orgCookie });
    expect(handed.status).toBe(302);
    expect(handed.headers.get("location")).toMatch(
      /^https:\/\/hello-acme\.forgeron\.test\/_sf\/session\?code=/,
    );

    // Signing out of the sign-in address ends it.
    const out = await form("/sign-out", {}, orgCookie);
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe("/signed-out");
    expect(await (await at(`${SIGN_IN}/`, { cookie: orgCookie })).text()).toContain(
      "Sign in to acme",
    );
  });

  it("burns a code after 5 wrong tries, and sends at most 5 codes an hour", async () => {
    await org("addPerson", { name: "Noa", email: "noa@acme.test" });
    await form("/code", { email: "noa@acme.test" });
    const code = codeIn((await mails())[0]?.text ?? "");
    const other = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i += 1) await form("/verify", { email: "noa@acme.test", code: other });
    expect((await form("/verify", { email: "noa@acme.test", code })).status).toBe(400);
    for (let i = 0; i < 5; i += 1) await form("/code", { email: "noa@acme.test" });
    expect((await mails()).length).toBe(4);
  });

  it("adds a passkey, then signs in with it, once per challenge", async () => {
    const ivy = (await org("addPerson", { name: "Ivy", email: "ivy@acme.test" })) as string;
    const { token } = (await org("startSession", ivy, "email_code")) as { token: string };
    const orgCookie = `__Host-sf_org=${token}`;
    const party = { origin: SIGN_IN, rpId: "acme.forgeron.test" };

    expect((await call("/passkey/register/options", {})).status).toBe(401);
    const options = (await (await call("/passkey/register/options", {}, orgCookie)).json()) as {
      challenge: string;
      rpId: string;
      user: { name: string };
    };
    expect(options.rpId).toBe(party.rpId);
    expect(options.user.name).toBe("ivy@acme.test");
    const made = await create("ES256", { ...party, challenge: options.challenge });
    // Another person's session cannot use this challenge, and it is used once.
    const added = await call("/passkey/register", { credential: made.response }, orgCookie);
    expect(await added.json()).toEqual({ ok: true });
    expect((await call("/passkey/register", { credential: made.response }, orgCookie)).status).toBe(
      400,
    );

    const signIn = (await (await call("/passkey/sign-in/options", {})).json()) as {
      challenge: string;
    };
    const assertion = await get(made.passkey, { ...party, challenge: signIn.challenge });
    const signed = await call("/passkey/sign-in", {
      credential: assertion,
      app: "hello",
      return: "/y",
    });
    expect(signed.status).toBe(200);
    expect(await signed.json()).toEqual({ ok: true, next: "/?app=hello&return=%2Fy" });
    const passkeyCookie = setCookie(signed);
    expect(passkeyCookie).toMatch(/^__Host-sf_org=/);
    const page = await at(`${SIGN_IN}/`, { cookie: passkeyCookie });
    expect(await page.text()).toContain("1 passkey.");
    // The same answer again: its challenge is spent.
    expect((await call("/passkey/sign-in", { credential: assertion })).status).toBe(401);

    // A passkey made for an app's address is refused by the sign-in.
    const elsewhere = (await (await call("/passkey/sign-in/options", {})).json()) as {
      challenge: string;
    };
    const phished = await get(made.passkey, {
      origin: APP,
      rpId: "acme.forgeron.test",
      challenge: elsewhere.challenge,
    });
    expect(await (await call("/passkey/sign-in", { credential: phished })).json()).toMatchObject({
      ok: false,
      reason: "wrong_origin",
    });
  });

  it("signs out of every app from an app's address", async () => {
    const leo = (await org("addPerson", { name: "Leo", email: "leo@acme.test" })) as string;
    await org("addToTeam", leo, "admin");
    const { token } = (await org("startSession", leo, "passkey")) as { token: string };
    const handed = await at(`${SIGN_IN}/?app=hello`, { cookie: `__Host-sf_org=${token}` });
    const traded = await at(handed.headers.get("location") ?? "");
    const appCookie = setCookie(traded);
    const say = () =>
      at(`${APP}/api/greetings.sayHello`, {
        method: "POST",
        body: JSON.stringify({ name: "x" }),
        cookie: appCookie,
      });
    expect((await say()).status).toBe(200);
    // Only a POST from the app's own pages.
    expect((await at(`${APP}/_sf/sign-out`, { cookie: appCookie })).status).toBe(405);
    const out = await at(`${APP}/_sf/sign-out`, {
      method: "POST",
      headers: { origin: APP },
      cookie: appCookie,
    });
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe(`${SIGN_IN}/signed-out`);
    expect((await say()).status).toBe(401);
    expect(await (await at(`${SIGN_IN}/`, { cookie: `__Host-sf_org=${token}` })).text()).toContain(
      "Sign in to acme",
    );
  });
});

describe("the directory of an Organization, as sf-members keeps it", () => {
  it("has the built-in teams, and lets a team be given only what the giver holds", async () => {
    expect(await org("teams")).toEqual(
      expect.arrayContaining([
        { id: "admin", name: "Admins", builtIn: true },
        { id: "developer", name: "Developers", builtIn: true },
      ]),
    );
    const ada = (await org("addPerson", { name: "Ada", email: "ada@acme.test" })) as string;
    const dev = (await org("addPerson", { name: "Dev", email: "dev@acme.test" })) as string;
    await org("addToTeam", ada, "admin");
    await org("addToTeam", dev, "developer");
    expect(await org("platformPermissions", dev)).toEqual([
      "apps.read",
      "apps.write",
      "apps.publish",
      "apps.data",
      "access.read",
      "marketplace.read",
    ]);
    await org("putTeam", "support", "Support");
    // A developer cannot give what they do not hold; an admin can; nobody changes the admins.
    expect(await org("setTeamPermissions", dev, "support", ["members.write"])).toEqual({
      ok: false,
      missing: ["members.read", "members.write"],
    });
    expect(
      await org("setTeamPermissions", ada, "support", ["members.read", "members.write"]),
    ).toEqual({ ok: true });
    expect(await org("setTeamPermissions", ada, "admin", [])).toEqual({
      ok: false,
      reason: "locked_team",
    });
    const sam = (await org("addPerson", { name: "Sam", email: "sam@acme.test" })) as string;
    await org("addToTeam", sam, "support");
    expect(await org("platformPermissions", sam)).toEqual(["members.read", "members.write"]);
    await org("setActive", sam, false);
    expect(await org("platformPermissions", sam)).toEqual([]);
    expect(await org("person", sam)).toMatchObject({ kind: "member", disabled: true });
  });

  it("invites an address by mail; the link makes the person, in the invited teams, once", async () => {
    const ada = (await org("people")) as { id: string; email: string }[];
    const by = ada.find((p) => p.email === "ada@acme.test")?.id ?? null;
    await org("putTeam", "sales", "Sales");
    // A second invitation of the same address withdraws the first.
    const first = (await org("invite", "Zoe@Acme.test ", ["sales"], by)) as { token: string };
    const invited = (await org("invite", "zoe@acme.test", ["sales"], by)) as {
      token: string;
      email: string;
    };
    expect(invited.email).toBe("zoe@acme.test");
    expect((await at(`${SIGN_IN}/invite?token=${first.token}`)).status).toBe(410);

    const page = await at(`${SIGN_IN}/invite?token=${invited.token}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("You are invited as zoe@acme.test.");
    // From another site, nothing happens.
    expect(
      (await form("/invite", { token: invited.token, name: "Zoe" }, undefined, APP)).status,
    ).toBe(403);
    const joined = await form("/invite", { token: invited.token, name: "Zoe" });
    expect(joined.status).toBe(200);
    expect(await joined.text()).toContain("Welcome, Zoe");
    const zoeCookie = setCookie(joined);
    expect(await (await at(`${SIGN_IN}/`, { cookie: zoeCookie })).text()).toContain(
      "Signed in as zoe@acme.test.",
    );
    const zoe = ((await org("people")) as { email: string; teams: string[]; name: string }[]).find(
      (p) => p.email === "zoe@acme.test",
    );
    expect(zoe).toMatchObject({ name: "Zoe", teams: ["sales"] });

    // Once only; and an address that is already a person cannot be invited.
    expect((await form("/invite", { token: invited.token, name: "Eve" })).status).toBe(410);
    const reply = await worker.fetch("/__test/org?org=acme", {
      method: "POST",
      body: JSON.stringify({ method: "invite", args: ["zoe@acme.test", [], by] }),
    });
    expect(reply.status).toBe(500);
  });
});

describe("the Administration ops of an Organization", () => {
  const admin = (op: string, args: unknown, by: string) =>
    org("admin", op, args, by, "forgeron.admin");

  it("answers the ops for the person's own rights, and acts on the directory", async () => {
    const root = (await org("addPerson", { name: "Ruth", email: "ruth@admin.test" })) as string;
    await org("addToTeam", root, "admin");
    const plain = (await org("addPerson", { name: "Paul", email: "paul@admin.test" })) as string;
    // Someone without the permission is refused, and nothing changes.
    expect(await admin("admin.members.list", {}, plain)).toMatchObject({
      ok: false,
      kind: "permission_denied",
    });
    // An admin lists the people, and invites an address into a team.
    const listed = (await admin("admin.members.list", {}, root)) as {
      ok: true;
      value: { people: { id: string; email: string }[] };
    };
    expect(listed.value.people.map((p) => p.email)).toEqual(
      expect.arrayContaining(["ruth@admin.test", "paul@admin.test"]),
    );
    await admin("admin.teams.put", { id: "ops", name: "Operations" }, root);
    const invited = (await admin(
      "admin.members.invite",
      { email: "Ida@Admin.test", teams: ["ops"] },
      root,
    )) as { ok: true; value: { invitation: { email: string; invited_by: string } } };
    expect(invited.value.invitation).toMatchObject({ email: "ida@admin.test", invited_by: root });
    expect(
      await admin("admin.members.invite", { email: "ida@admin.test", teams: [] }, root),
    ).toMatchObject({ ok: true });
    expect(
      await admin("admin.members.invite", { email: "ruth@admin.test", teams: [] }, root),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });
    // Teams: a person goes in and out; people cannot turn themselves off.
    await admin("admin.teams.set_member", { team: "ops", person: plain, member: true }, root);
    const teams = (await admin("admin.teams.list", {}, root)) as {
      value: { teams: { id: string; people: string[] }[] };
    };
    expect(teams.value.teams.find((t) => t.id === "ops")?.people).toEqual([plain]);
    expect(
      await admin("admin.members.set_disabled", { person: root, disabled: true }, root),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });
    expect(
      await admin("admin.members.set_disabled", { person: plain, disabled: true }, root),
    ).toEqual({
      ok: true,
      value: {},
    });
    expect(await org("person", plain)).toMatchObject({ disabled: true });
  });

  it("takes back an invitation, deletes a team, and signs a person out everywhere", async () => {
    const root = (await org("addPerson", { name: "Uma", email: "uma@admin.test" })) as string;
    await org("addToTeam", root, "admin");
    const plain = (await org("addPerson", { name: "Tim", email: "tim@admin.test" })) as string;
    type Members = {
      value: {
        people: { id: string; last_seen_at: string | null; linked: boolean; passkeys: number }[];
        invitations: { id: string; email: string; teams: string[] }[];
      };
    };
    const members = async () => ((await admin("admin.members.list", {}, root)) as Members).value;
    const waiting = async () =>
      (await members()).invitations.find((i) => i.email === "wil@admin.test");
    await admin("admin.teams.put", { id: "field", name: "Field" }, root);
    await admin("admin.teams.set_member", { team: "field", person: plain, member: true }, root);
    await admin("admin.members.invite", { email: "wil@admin.test", teams: ["field"] }, root);

    // Deleted, the team is left out of a renewed invitation; its people stay.
    expect(await admin("admin.teams.delete", { id: "admin" }, root)).toMatchObject({ ok: false });
    expect(await admin("admin.teams.delete", { id: "field" }, root)).toEqual({
      ok: true,
      value: {},
    });
    expect(await admin("admin.teams.delete", { id: "field" }, root)).toMatchObject({ ok: false });
    expect(await org("person", plain)).toMatchObject({ teams: [], disabled: false });
    const first = await waiting();
    const renewed = await admin("admin.members.renew_invitation", { invitation: first?.id }, root);
    expect(renewed).toMatchObject({ ok: true, value: { invitation: { teams: [] } } });
    const second = await waiting();
    expect(second?.id).not.toBe(first?.id);
    // The first is gone, and so is the second once taken back.
    const cancel = (invitation?: string) =>
      admin("admin.members.cancel_invitation", { invitation }, root);
    expect(await cancel(first?.id)).toMatchObject({ ok: false, kind: "precondition_failed" });
    expect(await cancel(second?.id)).toEqual({ ok: true, value: {} });
    expect(await waiting()).toBeUndefined();

    const tim = async () => (await members()).people.find((p) => p.id === plain);
    expect(await tim()).toMatchObject({ last_seen_at: null, linked: false, passkeys: 0 });
    const { token } = (await org("startSession", plain, "email_code")) as { token: string };
    expect((await tim())?.last_seen_at).toMatch(/^20/);
    expect(await org("orgSessionOf", token)).toMatchObject({ person: plain });
    expect(await admin("admin.members.sign_out", { person: plain }, plain)).toMatchObject({
      kind: "permission_denied",
    });
    expect(await admin("admin.members.sign_out", { person: plain }, root)).toMatchObject({
      ok: true,
    });
    expect(await org("orgSessionOf", token)).toBeNull();
  });

  it("gives one person a role in an app, for a time", async () => {
    const root = (await org("addPerson", { name: "Eli", email: "eli@admin.test" })) as string;
    await org("addToTeam", root, "admin");
    const plain = (await org("addPerson", { name: "Noa", email: "noa@admin.test" })) as string;
    await org("installApp", "local.stock", {
      profiles: { editor: { grants: ["read", "write"] }, none: { grants: [], default: true } },
    });
    const grant = { kind: "profile", profile: "editor" };
    const set = (more: Record<string, unknown>) =>
      admin(
        "admin.apps.set_access",
        { app: "stock", subject: `person:${plain}`, grant, ...more },
        root,
      );
    const mayWrite = async () =>
      ((await org("decide", plain, "local.stock", "write")) as { decision: string }).decision;

    expect(await mayWrite()).toBe("deny");
    const until = new Date(Math.ceil(Date.now() / 1000) * 1000 + 3_600_000).toISOString();
    expect(await set({ until })).toEqual({ ok: true, value: {} });
    expect(await mayWrite()).toBe("allow");
    const listed = (await admin("admin.apps.list", {}, root)) as {
      value: { apps: { id: string; access: unknown[] }[] };
    };
    expect(listed.value.apps.find((a) => a.id === "stock")?.access).toContainEqual({
      subject: `person:${plain}`,
      grant,
      until,
    });
    // Past its time it gives nothing, and it is no longer listed.
    await org("setGrant", "local.stock", `person:${plain}`, grant, 1);
    expect(await mayWrite()).toBe("deny");
    expect((await org("appAccess", "local.stock")) as object).toMatchObject({ until: {} });

    expect(await set({ until: "2020-01-01T00:00:00Z" })).toMatchObject({ ok: false });
    expect(await set({ subject: "person:per_nobody" })).toMatchObject({ ok: false });
  });

  it("turns Sign in with Forgeron off, and reads the assistants people connected", async () => {
    const root = (await org("addPerson", { name: "Ivo", email: "ivo@admin.test" })) as string;
    await org("addToTeam", root, "admin");
    const on = { ok: true, value: { forgeron: true, company: null } };
    expect(await admin("admin.sign_in.get", {}, root)).toEqual(on);
    expect(await admin("admin.sign_in.set", { forgeron: false }, root)).toEqual({
      ok: true,
      value: { forgeron: false, company: null },
    });
    expect(await org("signInMethods")).toEqual({ forgeron: false, company: null });
    expect(await admin("admin.sign_in.set", { forgeron: true }, root)).toEqual(on);
    expect(await admin("admin.assistants.list", {}, root)).toMatchObject({ ok: true });
    expect(await admin("admin.assistants.disconnect", { connection: "gone" }, root)).toMatchObject({
      ok: false,
      kind: "precondition_failed",
    });
  });

  it("keeps an active admin, whoever holds the teams and the members", async () => {
    const people = (await org("people")) as { id: string; teams: string[]; disabled: boolean }[];
    const admins = people.filter((p) => p.teams.includes("admin") && !p.disabled);
    const [last, ...others] = admins as [(typeof admins)[0], ...typeof admins];
    await admin("admin.teams.put", { id: "hr", name: "HR" }, last.id);
    await org("setTeamPermissions", last.id, "hr", ["members.write", "teams.write"]);
    const hr = (await org("addPerson", { name: "Hugo", email: "hugo@admin.test" })) as string;
    await org("addToTeam", hr, "hr");
    for (const { id } of others) await org("removeFromTeam", id, "admin");
    const refused = { ok: false, kind: "precondition_failed" };
    const out = { team: "admin", person: last.id, member: false };
    expect(await admin("admin.teams.set_member", out, hr)).toMatchObject(refused);
    const off = { person: last.id, disabled: true };
    expect(await admin("admin.members.set_disabled", off, hr)).toMatchObject(refused);
    for (const { id } of others) await org("addToTeam", id, "admin");
    expect(await admin("admin.teams.set_member", out, last.id)).toMatchObject({ ok: true });
    await org("addToTeam", last.id, "admin");
  });

  it("lists the Marketplace for anyone, takes requests, and lets only an admin install", async () => {
    const root = (await org("addPerson", { name: "Mia", email: "mia@market.test" })) as string;
    await org("addToTeam", root, "admin");
    const plain = (await org("addPerson", { name: "Ona", email: "ona@market.test" })) as string;
    const listed = (await admin("admin.marketplace.list", {}, plain)) as {
      value: { apps: { app_id: string; installed: boolean; permissions: unknown[] }[] };
    };
    expect(listed.value.apps).toMatchObject([
      { app_id: "forgeron.tasks", installed: false, permissions: [{ permission: "mcp.expose" }] },
    ]);
    expect(
      await admin(
        "admin.marketplace.request",
        { app_id: "forgeron.tasks", note: "Our sprint" },
        plain,
      ),
    ).toEqual({ ok: true, value: {} });
    expect(
      await admin("admin.marketplace.request", { app_id: "forgeron.tasks", note: "" }, plain),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });
    // The admin sees the request; the member may not install.
    expect(
      await admin("admin.marketplace.install", { app_id: "forgeron.tasks" }, plain),
    ).toMatchObject({ ok: false, kind: "permission_denied" });
    const seen = (await admin("admin.marketplace.list", {}, root)) as {
      value: { requests: { note: string }[] };
    };
    expect(seen.value.requests.map((r) => r.note)).toEqual(["Our sprint"]);
    expect(await admin("admin.marketplace.install", { app_id: "forgeron.tasks" }, root)).toEqual({
      ok: true,
      value: { version: "0.1.0" },
    });
    const after = (await admin("admin.marketplace.list", {}, root)) as {
      value: { apps: { installed: boolean }[]; requests: unknown[] };
    };
    expect(after.value.apps[0]?.installed).toBe(true);
    expect(after.value.requests).toEqual([]);
  });

  it("lists the apps with their roles, sets who gets what, and searches the audit", async () => {
    const root = (await org("addPerson", { name: "Rex", email: "rex@admin.test" })) as string;
    await org("addToTeam", root, "admin");
    await org("installApp", "local.hello", {
      profiles: { reader: { grants: ["read"], default: true } },
    });
    const apps = (await admin("admin.apps.list", {}, root)) as {
      value: { apps: { id: string; profiles: { name: string }[] }[] };
    };
    const hello = apps.value.apps.find((a) => a.id === "hello");
    expect(hello?.profiles.map((p) => p.name)).toEqual(["reader"]);
    expect(
      await admin(
        "admin.apps.set_access",
        { app: "hello", subject: "team:admin", grant: { kind: "profile", profile: "none-such" } },
        root,
      ),
    ).toMatchObject({ ok: false, kind: "precondition_failed" });
    expect(
      await admin(
        "admin.apps.set_access",
        { app: "hello", subject: "team:admin", grant: { kind: "all" } },
        root,
      ),
    ).toEqual({ ok: true, value: {} });
    expect(await admin("admin.audit.search", { limit: 50 }, root)).toMatchObject({
      ok: true,
      value: { more: false },
    });
  });

  it("reads what an app logged for a person who may see apps, and for no one else", async () => {
    const dev = (await org("addPerson", { name: "Dev", email: "dev@admin.test" })) as string;
    await org("addToTeam", dev, "developer");
    for (const [op, args, value] of [
      ["admin.logs.search", {}, { more: false }],
      ["admin.logs.run", { run: "nothing" }, { detail: null }],
      ["admin.metrics.get", { step: "minute" }, { step: "minute" }],
      ["admin.errors.list", {}, { errors: [] }],
    ] as const) {
      expect({ op, reply: await admin(op, { app: "hello", ...args }, dev) }).toMatchObject({
        op,
        reply: { ok: true, value },
      });
      expect({ op, reply: await admin(op, { app: "nowhere", ...args }, dev) }).toMatchObject({
        op,
        reply: { ok: false, kind: "precondition_failed" },
      });
    }
    const eve = (await org("addPerson", { name: "Eve", email: "eve@admin.test" })) as string;
    expect(await admin("admin.logs.search", { app: "hello" }, eve)).toMatchObject({
      ok: false,
      kind: "permission_denied",
    });
  });

  it("reaches the Org Host from the App Host of Administration, for the person of the ticket", async () => {
    await worker.fetch("/__test/open?host=acme/forgeron.admin", {
      method: "POST",
      body: JSON.stringify({
        recording: "host-api/1",
        name: "admin",
        description: "Administration",
        app: { id: "forgeron.admin", version: "0.1.0" },
        grants: ["system.members.manage"],
        resources: [],
      }),
    });
    const app = async (method: string, ...args: unknown[]) =>
      (
        (await (
          await worker.fetch("/__test/app-host?host=acme/forgeron.admin", {
            method: "POST",
            body: JSON.stringify({ method, args }),
          })
        ).json()) as { result: unknown }
      ).result;
    const boss = (await org("addPerson", { name: "Bea", email: "bea@admin.test" })) as string;
    await org("addToTeam", boss, "admin");
    const { ticket } = (await app(
      "issueRequestTicket",
      {
        kind: "user",
        person: boss,
        session: "ses_0123456789ABCDEFGHJKMNPQRS",
        access: [],
        assurance: { method: "passkey", at: Math.floor(Date.now() / 1000) },
      },
      "req-admin",
    )) as { ticket: string };
    const reply = (await app("call", {
      op: "admin.members.list",
      resource: null,
      args: {},
      ctx: { request_id: "r", ticket },
    })) as { ok: boolean; result?: { people: { id: string }[] } };
    expect(reply.ok).toBe(true);
    expect(reply.result?.people.map((p) => p.id)).toContain(boss);
  });
});

describe("the deploys an Organization remembers", () => {
  it("lists the latest first, once each", async () => {
    await org("recordDeploy", "dep_AAAAAAAAAAAAAAAAAAAAAAAAAA", "acme.crm");
    await new Promise((r) => setTimeout(r, 5));
    await org("recordDeploy", "dep_BBBBBBBBBBBBBBBBBBBBBBBBBB", "acme.tasks");
    await org("recordDeploy", "dep_BBBBBBBBBBBBBBBBBBBBBBBBBB", "acme.tasks");
    const listed = (await org("deploys", 10)) as { id: string; app: string }[];
    expect(listed.map((d) => d.id)).toEqual([
      "dep_BBBBBBBBBBBBBBBBBBBBBBBBBB",
      "dep_AAAAAAAAAAAAAAAAAAAAAAAAAA",
    ]);
  });
});
