/**
 * The console in workerd, as a person in a browser goes through it, with no CLI: an account
 * (username, full name, mail address, passkey), the address proven by its code, an Organization
 * created and joined as its admin, its members invited, disabled and enabled, an invitation
 * withdrawn; and nobody else's Organization shown.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

beforeAll(async () => {
  const ca = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", ca.privateKey)) as ArrayBuffer,
  );
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_ACCOUNTS: "AccountsObject",
      SF_CONTROL: "ControlObject",
    },
    text: {
      APP: "{}",
      SF_IDENTITY_CA_ID: "forgeron-identity-ca-test",
      SF_IDENTITY_CA_KEY: toBase64(pkcs8),
      SF_TRUST_ROOT: JSON.stringify(trustRoot("forgeron")),
      SF_DOMAIN: "forgeron.test",
      SF_DOMAINS_ZONE: "zone",
    },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const CONSOLE = "https://console.forgeron.test";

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

const call = (path: string, body: unknown, cookie?: string) =>
  at(`${CONSOLE}${path}`, {
    method: "POST",
    headers: { origin: CONSOLE, "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(cookie === undefined ? {} : { cookie }),
  });

/** A form of a page, posted from its own address (`origin`). */
const form = (url: string, fields: Record<string, string>, cookie?: string) =>
  at(url, {
    method: "POST",
    headers: {
      origin: new URL(url).origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields).toString(),
    ...(cookie === undefined ? {} : { cookie }),
  });

const page = async (path: string, cookie: string) =>
  (await at(`${CONSOLE}${path}`, { cookie })).text();

const mails = async () =>
  (await (await worker.fetch("/__test/mail")).json()) as {
    org: string;
    to: string;
    subject: string;
    text: string;
  }[];

const codeOf = (text: string) => /: (\d{6})\n/.exec(text)?.[1] ?? "";

/** Steps 1 of the sign-up: the fields, then a passkey. Returns the console's cookie. */
async function signUp(handle: string, name: string, email: string): Promise<string> {
  const options = (await (
    await call("/passkey/create/options", { handle, name, email })
  ).json()) as {
    challenge: string;
    rpId: string;
  };
  const made = await create("ES256", {
    origin: CONSOLE,
    rpId: options.rpId,
    challenge: options.challenge,
  });
  const created = await call("/passkey/create", { credential: made.response });
  expect(created.status).toBe(200);
  expect(await created.json()).toMatchObject({ ok: true, next: "/" });
  return (created.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

/** Steps 1 and 2: an account whose address is proven. */
async function verifiedAccount(handle: string, name: string, email: string): Promise<string> {
  const cookie = await signUp(handle, name, email);
  const sent = (await mails()).filter((m) => m.to === email).at(-1);
  const verified = await form(
    `${CONSOLE}/email/verify`,
    { code: codeOf(sent?.text ?? "") },
    cookie,
  );
  expect(verified.headers.get("location")).toBe("/orgs/new");
  return cookie;
}

const first = (header: string | null) => (header ?? "").split(";")[0] ?? "";

/**
 * Sign in with Forgeron from an Organization's address `start`, as the browser goes: its sign-in
 * sends to the console, which asks once (`approve`), and the code comes back to the sign-in.
 * Returns the last answer (the callback's) and the consent page, when one was shown.
 */
async function withForgeron(
  start: string,
  consoleCookie: string,
  answer: "approve" | "deny" = "approve",
): Promise<{ callback: Response; consent: string | null; flow: string; url: string }> {
  const started = await at(start);
  expect(started.status).toBe(302);
  const flow = first(started.headers.get("set-cookie"));
  expect(flow).toMatch(/^__Host-sf_forgeron=/);
  const authorize = started.headers.get("location") ?? "";
  expect(new URL(authorize).origin).toBe(CONSOLE);
  let answered = await at(authorize, { cookie: consoleCookie });
  let consent: string | null = null;
  if (answered.status === 200) {
    consent = await answered.text();
    const field = (name: string) =>
      new RegExp(`name="${name}" value="([^"]+)"`).exec(consent ?? "")?.[1] ?? "";
    answered = await form(
      `${CONSOLE}/authorize`,
      { org: field("org"), state: field("state"), challenge: field("challenge"), answer },
      consoleCookie,
    );
  }
  const url = answered.headers.get("location") ?? "";
  const callback = await at(url, { cookie: flow });
  return { callback, consent, flow, url };
}

/** The Organization cookie a sign-in answer sets. */
const orgCookieOf = (response: Response) =>
  (response.headers.get("set-cookie") ?? "")
    .split(/,\s*(?=__Host-)/)
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith("__Host-sf_org=") && c !== "__Host-sf_org=") ?? "";

describe("the console, without the CLI", () => {
  it("names every field of the sign-up with a line of help", async () => {
    const welcome = await (await at(`${CONSOLE}/`)).text();
    expect(welcome).toContain('href="/sign-up"');
    const signUpPage = await (await at(`${CONSOLE}/sign-up`)).text();
    for (const label of ["Your name", "Work email", "Username"])
      expect(signUpPage).toContain(`>${label}</label>`);
    expect(signUpPage).toContain('class="fg-field-hint"');
    expect(signUpPage).toContain("Create a passkey");
  });

  it("proves the mail address by a code before anything else", async () => {
    const cookie = await signUp("camille", "Camille Roux", "Camille@Example.test");
    const sent = (await mails()).filter((m) => m.to === "camille@example.test");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toMatch(/^\d{6} is your Forgeron Cloud code$/);
    // Until then, every console page leads back to the code.
    expect(await page("/", cookie)).toContain("We sent a 6-digit code");
    expect((await at(`${CONSOLE}/orgs/new`, { cookie })).headers.get("location")).toBe("/");
    expect(
      (await form(`${CONSOLE}/orgs/new`, { name: "X", handle: "xorg" }, cookie)).headers.get(
        "location",
      ),
    ).toBe("/");
    // A wrong code is refused; a new code replaces the old one.
    const wrong = await form(`${CONSOLE}/email/verify`, { code: "000000" }, cookie);
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("This code is wrong or too old");
    await form(`${CONSOLE}/email/send`, { email: "camille@example.test" }, cookie);
    const again = (await mails()).filter((m) => m.to === "camille@example.test");
    expect(again).toHaveLength(1);
    expect(
      (await form(`${CONSOLE}/email/verify`, { code: codeOf(sent[0]?.text ?? "") }, cookie)).status,
    ).toBe(400);
    const ok = await form(
      `${CONSOLE}/email/verify`,
      { code: codeOf(again[0]?.text ?? "") },
      cookie,
    );
    expect(ok.status).toBe(303);
    expect(await page("/", cookie)).toContain("No organization yet");
    // Another account cannot take a proven address.
    expect(
      await (
        await call("/passkey/create/options", {
          handle: "other",
          name: "Other",
          email: "camille@example.test",
        })
      ).json(),
    ).toMatchObject({ ok: false, reason: "email_taken" });
  });

  it("creates an Organization, joins it as admin, invites and manages its members", async () => {
    const cookie = await verifiedAccount("lea", "Léa Moreau", "lea@acme.test");
    const newOrg = await page("/orgs/new", cookie);
    expect(newOrg).toContain(">Name</label>");
    expect(newOrg).toContain(".forgeron.test</span>");

    const refused = await form(`${CONSOLE}/orgs/new`, { name: "Admin", handle: "admin" }, cookie);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("kept for Forgeron Cloud itself");

    // The form asks only its name and address: no app to tick, no icon.
    expect(newOrg).not.toContain('type="checkbox"');
    expect(newOrg).not.toContain('type="file"');
    // Where its servers are is said, not asked: only Europe is open.
    expect(newOrg).toContain("Europe");
    expect(newOrg).not.toContain('type="radio"');
    expect(newOrg).not.toContain(">Soon<");
    // A closed region is not created, even when the form is forged.
    const closed = await form(
      `${CONSOLE}/orgs/new`,
      { name: "Acme", handle: "acmeus", region: "us" },
      cookie,
    );
    expect(closed.status).toBe(400);
    expect(await closed.text()).toContain("This region is not open yet");
    // Created: its setup comes next.
    const created = await form(`${CONSOLE}/orgs/new`, { name: "Acme", handle: "acme" }, cookie);
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/orgs/acme/setup");
    // Before joining, the console offers it.
    expect(await page("/orgs/acme", cookie)).toContain("Join as admin");
    // Its creator goes in by Sign in with Forgeron, already agreed, linked as admin.
    const entered = await form(`${CONSOLE}/orgs/acme/join`, {}, cookie);
    const start = entered.headers.get("location") ?? "";
    expect(start).toBe("https://acme.forgeron.test/forgeron/start");
    const joined = await withForgeron(start, cookie);
    expect(joined.consent).toBeNull();
    expect(joined.callback.status).toBe(302);
    expect(joined.callback.headers.get("location")).toBe("/");
    const orgCookie = orgCookieOf(joined.callback);
    expect(orgCookie).toMatch(/^__Host-sf_org=/);
    // Signed in to the Organization, with no hub yet: the way back to the console.
    const signedIn = await (await at("https://acme.forgeron.test/", { cookie: orgCookie })).text();
    expect(signedIn).toContain("https://console.forgeron.test/orgs/acme");
    expect(signedIn).toContain("Léa Moreau");

    let acme = await page("/orgs/acme", cookie);
    expect(acme).not.toContain("Join as admin");
    expect(acme).toContain('href="https://acme.forgeron.test/forgeron/start"');
    expect(acme).toContain("No app yet");
    expect(acme).toContain("acme.forgeron.test");
    // Its sidebar: what runs, then its people. The audit log lives in Administration.
    for (const section of ["apps", "hosting", "builds", "logs", "usage", "settings"])
      expect(acme).toContain(`href="/orgs/acme/${section}"`);
    for (const section of ["members", "mcp"])
      expect(acme).toContain(`href="/orgs/acme/settings/${section}"`);
    expect(acme).not.toContain('href="/orgs/acme/audit"');
    expect(acme).toContain('id="fc-switch"');
    acme = await page("/orgs/acme/settings/members", cookie);
    expect(acme).toContain("lea@acme.test");
    expect(acme).toContain(">Admin</span>");
    expect(acme).toContain(">Linked</span>");
    expect(await page("/", cookie)).toContain('href="/orgs/acme"');
    // Every entry of both sidebars opens a page of its own, lit in the sidebar.
    const home = await page("/", cookie);
    const entries = [
      ...home.matchAll(
        /class="fg-nav-i[^"]*"[^>]*?href="([^"]+)"|href="([^"]+)" class="fg-nav-i[^"]*"/g,
      ),
    ]
      .map((m) => m[1] ?? m[2] ?? "")
      .filter((href) => href.startsWith("/"));
    expect(entries).toContain("/billing");
    // The page is the kit's workspace shell; its switcher is the browser's popover, and the
    // menu key of a phone is wired by the one script the page's policy lets in.
    expect(home).toContain("fg-ws-app");
    expect(home).toContain('popoverTarget="fc-switch"');
    const shown = await at(`${CONSOLE}/`, { cookie });
    const nonce = /'nonce-([^']+)'/.exec(shown.headers.get("content-security-policy") ?? "")?.[1];
    expect(await shown.text()).toContain(`<script nonce="${nonce}">`);
    expect(entries).toContain("/developer/submissions");
    for (const href of [
      ...entries,
      ...["", "/apps", "/hosting", "/builds", "/logs", "/usage", "/settings"].map(
        (path) => `/orgs/acme${path}`,
      ),
      "/orgs/acme/settings/mcp",
    ]) {
      const opened = await at(`${CONSOLE}${href}`, { cookie });
      expect({ href, status: opened.status }).toEqual({ href, status: 200 });
      expect(await opened.text()).toMatch(
        new RegExp(`href="${href}" class="fg-nav-i fg-on" aria-current="page"`),
      );
    }

    // Hosting is one page with four tabs, each at its own path, all lit as Hosting.
    for (const [tab, text] of [
      ["", "Organization server"],
      ["/apps", "No app yet"],
      ["/domains", "acme.forgeron.test"],
      ["/backups", "The first backup runs tonight"],
    ] as const) {
      const opened = await at(`${CONSOLE}/orgs/acme/hosting${tab}`, { cookie });
      expect({ tab, status: opened.status }).toEqual({ tab, status: 200 });
      const body = await opened.text();
      expect(body).toContain(text);
      expect(body).toContain(
        'href="/orgs/acme/hosting" class="fg-nav-i fg-on" aria-current="page"',
      );
      expect(body).not.toContain("Cloudflare");
    }
    // The old pages of Settings lead to the tabs (303), for the links already shared.
    for (const [old, now] of [
      ["hosting", ""],
      ["domains", "/domains"],
      ["data", "/backups"],
    ] as const) {
      const moved = await at(`${CONSOLE}/orgs/acme/settings/${old}`, { cookie });
      expect(moved.status).toBe(303);
      expect(moved.headers.get("location")).toBe(`/orgs/acme/hosting${now}`);
    }
    // The pages that moved lead to where their content is.
    for (const [old, now] of [
      ["updates", "/orgs/acme/apps"],
      // Administration keeps the audit log; this Organization has not received it yet.
      ["audit", "/orgs/acme/settings"],
    ] as const) {
      const moved = await at(`${CONSOLE}/orgs/acme/${old}`, { cookie });
      expect({ old, status: moved.status, to: moved.headers.get("location") }).toEqual({
        old,
        status: 303,
        to: now,
      });
    }
    // An app of the Organization that does not exist is said so, with no detail.
    const none = await at(`${CONSOLE}/orgs/acme/hosting/apps/nothing`, { cookie });
    expect(none.status).toBe(404);
    expect(await none.text()).toContain("No such app");

    // A domain of its own: connected to an app, checked, then removed.
    const domains = `${CONSOLE}/orgs/acme/domains`;
    const own = { app: "acme.notes", host: "Help.Acme.test" };
    const unknown = await form(`${domains}/add`, own, cookie);
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain("There is no app acme.notes in acme.");
    await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ call: { method: "installApp", args: ["acme.notes", {}] } }),
    });
    const added = await form(`${domains}/add`, own, cookie);
    expect(added.headers.get("location")).toBe("/orgs/acme/hosting/domains");
    expect(await page("/orgs/acme/hosting/domains", cookie)).toContain(
      "Waiting for its DNS record",
    );
    const host = "help.acme.test";
    for (const action of ["check", "primary", "remove"])
      expect((await form(`${domains}/${action}`, { host }, cookie)).status).toBe(303);
    expect(await page("/orgs/acme/hosting/domains", cookie)).not.toContain(host);
    expect((await form(`${domains}/remove`, { host }, cookie)).status).toBe(400);

    // A member invited by mail.
    const invited = await form(
      `${CONSOLE}/orgs/acme/invite`,
      { email: "Sam@Acme.test", role: "member" },
      cookie,
    );
    expect(invited.headers.get("location")).toBe(
      "/orgs/acme/settings/members?invited=sam%40acme.test",
    );
    const mail = (await mails()).find((m) => m.to === "sam@acme.test");
    expect(mail?.text).toContain("Léa Moreau (@lea) invited you to Acme");
    const link = /(https:\/\/acme\.forgeron\.test\/invite\?token=\S+)/.exec(mail?.text ?? "")?.[1];
    expect(link).toBeDefined();
    acme = await page("/orgs/acme/settings/members", cookie);
    expect(acme).toContain("Invitations waiting");
    expect(acme).toContain("sam@acme.test");

    // Withdrawn, the link stops working; invited again, Sam joins.
    const invitation = /name="invitation" value="(inv_[^"]+)"/.exec(acme)?.[1] ?? "";
    await form(`${CONSOLE}/orgs/acme/invitations/revoke`, { invitation }, cookie);
    expect((await at(link ?? "")).status).toBe(410);
    await form(`${CONSOLE}/orgs/acme/invite`, { email: "sam@acme.test", role: "member" }, cookie);
    const again = (await mails()).find((m) => m.to === "sam@acme.test");
    const token = new URL(/(https:\/\/\S+)/.exec(again?.text ?? "")?.[1] ?? "").searchParams.get(
      "token",
    );
    await form("https://acme.forgeron.test/invite", { token: token ?? "", name: "Sam" });
    acme = await page("/orgs/acme/settings/members", cookie);
    expect(acme).not.toContain("Invitations waiting");
    const sam = /name="person" value="(per_[^"]+)"/.exec(acme)?.[1] ?? "";
    expect(sam).not.toBe("");

    // Disabled, then enabled again; the last admin and yourself cannot be disabled.
    await form(`${CONSOLE}/orgs/acme/members/disable`, { person: sam }, cookie);
    expect(await page("/orgs/acme/settings/members", cookie)).toContain(">Disabled</span>");
    await form(`${CONSOLE}/orgs/acme/members/enable`, { person: sam }, cookie);
    expect(await page("/orgs/acme/settings/members", cookie)).not.toContain(">Disabled</span>");
    const people = (await (
      await worker.fetch("/__test/install?org=acme", {
        method: "POST",
        body: JSON.stringify({ call: { method: "people", args: [] } }),
      })
    ).json()) as { id: string; email: string }[];
    const lea = people.find((p) => p.email === "lea@acme.test")?.id ?? "";
    const self = await form(`${CONSOLE}/orgs/acme/members/disable`, { person: lea }, cookie);
    expect(await self.text()).toContain("You cannot disable yourself");

    // Twice the same member is refused.
    const twice = await form(`${CONSOLE}/orgs/acme/invite`, { email: "sam@acme.test" }, cookie);
    expect(await twice.text()).toContain("sam@acme.test is already a member");
  });

  it("sets up a new Organization: its icon, its apps, its people, then Ready", async () => {
    const cookie = await verifiedAccount("ana", "Ana Silva", "ana@omega.test");
    await form(`${CONSOLE}/orgs/new`, { name: "Omega Labs", handle: "omega" }, cookie);
    // The first step: the icon, with the steps, the preview of its hub and the anvil as favicon.
    const first = await at(`${CONSOLE}/orgs/omega/setup`, { cookie });
    expect(first.status).toBe(200);
    const icon = await first.text();
    expect(icon).toContain("Add your icon");
    expect(icon).toContain("1 of 3");
    expect(icon).toContain('name="icon"');
    expect(icon).toContain("Hello, Ana");
    expect(icon).toContain("omega.forgeron.test");
    expect(icon).toContain('rel="icon" href="data:image/svg+xml');
    // Its script is let in by the page's policy; the kit's components set style attributes, which it allows.
    const policy = first.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? "none";
    expect(icon).toContain(`<script nonce="${nonce}" type="module">`);
    expect(policy).toContain("style-src-attr 'unsafe-inline'");

    // Continue with no file: on to the apps.
    const skipped = await form(`${CONSOLE}/orgs/omega/setup/icon`, {}, cookie);
    expect(skipped.headers.get("location")).toBe("/orgs/omega/setup?step=apps");
    // Not an image: said on the same step.
    const bad = new FormData();
    bad.set("icon", new Blob(["hello"], { type: "image/png" }), "x.png");
    const refused = await at(`${CONSOLE}/orgs/omega/setup/icon`, {
      method: "POST",
      headers: { origin: CONSOLE },
      body: bad,
      cookie,
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("must be a PNG, JPEG, WebP or SVG");
    // An SVG: it becomes the avatar, the favicon of the setup, and of its sign-in.
    const good = new FormData();
    good.set(
      "icon",
      new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'], {
        type: "image/svg+xml",
      }),
      "o.svg",
    );
    const set = await at(`${CONSOLE}/orgs/omega/setup/icon`, {
      method: "POST",
      headers: { origin: CONSOLE },
      body: good,
      cookie,
    });
    expect(set.headers.get("location")).toBe("/orgs/omega/setup?step=apps");
    const back = await page("/orgs/omega/setup?step=icon", cookie);
    expect(back).toContain('rel="icon" href="/orgs/omega/icon"');
    expect(back).toContain(">Remove</button>");

    // The apps: only what can be installed is offered, and none is released here.
    const apps = await page("/orgs/omega/setup?step=apps", cookie);
    expect(apps).toContain("Choose the first apps");
    expect(apps).toContain("None is ready to install right now");
    expect(apps).not.toContain('value="forgeron.tasks"');
    expect(apps).not.toContain(">Soon<");
    expect(apps).not.toContain('value="forgeron.hub"');
    expect(apps).not.toContain('value="forgeron.admin"');
    const picked = await form(
      `${CONSOLE}/orgs/omega/setup/apps`,
      { app: "forgeron.tasks" },
      cookie,
    );
    expect(picked.headers.get("location")).toBe("/orgs/omega/setup?step=people");

    // The people: a wrong address is said, the right ones get their mail, as members.
    const wrong = await form(
      `${CONSOLE}/orgs/omega/setup/people`,
      { emails: "bob@omega.test, nope", role: "member" },
      cookie,
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("Check nope");
    const sent = await form(
      `${CONSOLE}/orgs/omega/setup/people`,
      { emails: "Bob@omega.test\ncarla@omega.test; bob@omega.test", role: "member" },
      cookie,
    );
    expect(sent.headers.get("location")).toBe("/orgs/omega/setup?step=ready");
    const invites = (await mails()).filter((m) => m.org === "omega");
    expect(invites.map((m) => m.to).sort()).toEqual(["bob@omega.test", "carla@omega.test"]);
    const members = await page("/orgs/omega/settings/members", cookie);
    expect(members).toContain("carla@omega.test");

    // Ready: what is done, what is left, and the way in.
    const ready = await page("/orgs/omega/setup?step=ready", cookie);
    expect(ready).toContain("Omega Labs is online");
    expect(ready).toContain('action="/orgs/omega/join"');

    // The console's overview keeps what is left, until hidden.
    let overview = await page("/orgs/omega", cookie);
    expect(overview).toContain("Finish setting up Omega Labs");
    expect(overview).toContain("3 of 4 done");
    expect(overview).toContain('href="/orgs/omega/setup?step=apps"');
    const hidden = await form(`${CONSOLE}/orgs/omega/setup/hide`, {}, cookie);
    expect(hidden.headers.get("location")).toBe("/orgs/omega");
    overview = await page("/orgs/omega", cookie);
    expect(overview).not.toContain("Finish setting up");

    // Nobody else's setup.
    const eve = await verifiedAccount("otto", "Otto", "otto@evil.test");
    expect((await at(`${CONSOLE}/orgs/omega/setup`, { cookie: eve })).status).toBe(404);
    expect((await form(`${CONSOLE}/orgs/omega/setup/hide`, {}, eve)).status).toBe(404);
  });

  it("shows nobody else's Organization, and does nothing to it", async () => {
    const owner = await verifiedAccount("max", "Max", "max@beta.test");
    await form(`${CONSOLE}/orgs/new`, { name: "Beta", handle: "beta" }, owner);
    const other = await verifiedAccount("eve", "Eve", "eve@evil.test");
    const seen = await at(`${CONSOLE}/orgs/beta`, { cookie: other });
    expect(seen.status).toBe(404);
    expect(await seen.text()).not.toContain("max@beta.test");
    const tried = await form(`${CONSOLE}/orgs/beta/invite`, { email: "eve@evil.test" }, other);
    expect(tried.status).toBe(404);
    expect((await mails()).some((m) => m.to === "eve@evil.test" && m.org === "beta")).toBe(false);
    // Another site cannot post a form of the console.
    const forged = await at(`${CONSOLE}/orgs/beta/invite`, {
      method: "POST",
      cookie: owner,
      headers: {
        origin: "https://evil.test",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "email=eve%40evil.test",
    });
    expect(forged.status).toBe(403);
    // A browser sends `Origin: null` with a form under `no-referrer`: the pages keep their origin
    // for their own address, or no form of theirs would pass the check above.
    const page = await at(`${CONSOLE}/sign-up`);
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    expect(await page.text()).not.toContain("no-referrer");
    // A new Organization's form ends on its own address: the browser follows that redirect only
    // if form-action lets it.
    const newOrg = await at(`${CONSOLE}/orgs/new`, { cookie: owner });
    expect(newOrg.headers.get("content-security-policy")).toContain(
      "form-action 'self' https://*.forgeron.test",
    );
    // Its owner can join it later from the console.
    const join = await form(`${CONSOLE}/orgs/beta/join`, {}, owner);
    expect(join.headers.get("location")).toBe("https://beta.forgeron.test/forgeron/start");
    // Its policy lets the console's forms end at an Organization's address.
    expect(join.headers.get("content-security-policy") ?? "").toBe("");
    expect(
      (await at(`${CONSOLE}/orgs/beta`, { cookie: owner })).headers.get("content-security-policy"),
    ).toContain("form-action 'self' https://*.forgeron.test");
  });
});

describe("Sign in with Forgeron", () => {
  it("lets in a member or a person invited, once agreed, and nobody else", async () => {
    const nina = await verifiedAccount("nina", "Nina Petit", "nina@gamma.test");
    await form(`${CONSOLE}/orgs/new`, { name: "Gamma", handle: "gamma" }, nina);
    const entered = await form(`${CONSOLE}/orgs/gamma/join`, {}, nina);
    expect((await withForgeron(entered.headers.get("location") ?? "", nina)).callback.status).toBe(
      302,
    );
    await form(`${CONSOLE}/orgs/gamma/invite`, { email: "tom@gamma.test", role: "member" }, nina);

    // The sign-in offers it first.
    const signIn = await (
      await at("https://gamma.forgeron.test/?app=tasks&return=%2Fissues")
    ).text();
    expect(signIn).toContain(
      'href="/forgeron/start?app=tasks&amp;return=%2Fissues" id="forgeron-sign-in"',
    );

    // Tom, invited, has a Forgeron account at the same proven address: asked once, then in.
    const tom = await verifiedAccount("tom", "Tom Roux", "tom@gamma.test");
    const firstTime = await withForgeron(
      "https://gamma.forgeron.test/forgeron/start?app=tasks&return=%2Fissues",
      tom,
    );
    expect(firstTime.consent).toContain("Sign in to Gamma with Forgeron?");
    expect(firstTime.consent).toContain("tom@gamma.test");
    expect(firstTime.callback.status).toBe(302);
    expect(firstTime.callback.headers.get("location")).toBe("/?app=tasks&return=%2Fissues");
    expect(orgCookieOf(firstTime.callback)).toMatch(/^__Host-sf_org=/);
    let gamma = await page("/orgs/gamma/settings/members", nina);
    expect(gamma).not.toContain("Invitations waiting");
    expect(gamma.match(/>Linked<\/span>/g)?.length).toBe(2);

    // The code works once: played again, it opens nothing.
    const replay = await at(firstTime.url, { cookie: firstTime.flow });
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("took too long or was already used");
    expect(orgCookieOf(replay)).toBe("");

    // A code is bound to the sign-in that asked for it: another browser's flow cannot use it.
    const other = await at("https://gamma.forgeron.test/forgeron/start");
    const stolen = await at(
      (await at(other.headers.get("location") ?? "", { cookie: tom })).headers.get("location") ??
        "",
      { cookie: firstTime.flow },
    );
    expect(stolen.status).toBe(400);

    // The second time, nothing is asked.
    const again = await withForgeron("https://gamma.forgeron.test/forgeron/start", tom);
    expect(again.consent).toBeNull();
    expect(orgCookieOf(again.callback)).toMatch(/^__Host-sf_org=/);

    // A Forgeron account alone opens nothing.
    const eve = await verifiedAccount("eve2", "Eve", "eve@outside.test");
    const refused = await withForgeron("https://gamma.forgeron.test/forgeron/start", eve);
    expect(refused.callback.status).toBe(400);
    expect(await refused.callback.text()).toContain("not a member of this Organization");
    expect(orgCookieOf(refused.callback)).toBe("");

    // Cancelled at the console: back to the sign-in, signed out.
    const zoe = await verifiedAccount("zoe2", "Zoé", "zoe@gamma.test");
    const cancelled = await withForgeron("https://gamma.forgeron.test/forgeron/start", zoe, "deny");
    expect(cancelled.url).toBe("https://gamma.forgeron.test/");

    // Disabled, a linked member is refused too.
    const tomId = /name="person" value="(per_[^"]+)"/.exec(gamma)?.[1] ?? "";
    await form(`${CONSOLE}/orgs/gamma/members/disable`, { person: tomId }, nina);
    const disabled = await withForgeron("https://gamma.forgeron.test/forgeron/start", tom);
    expect(disabled.callback.status).toBe(400);
    await form(`${CONSOLE}/orgs/gamma/members/enable`, { person: tomId }, nina);

    // Turned off by an admin: not offered, and a code still on its way is refused.
    gamma = await page("/orgs/gamma/settings", nina);
    expect(gamma).toContain("With a Forgeron account");
    expect(gamma).toContain("First page");
    // An app that is not live cannot be made the default.
    const notLive = await form(`${CONSOLE}/orgs/gamma/default-app`, { app: "nope" }, nina);
    expect(await notLive.text()).toContain("That app is not live.");
    // The Builds page lists nothing yet, and no other build is found.
    expect(await page("/orgs/gamma/builds", nina)).toContain("No build yet");
    const noBuild = await at(`${CONSOLE}/orgs/gamma/builds/dep_00000000000000000000000000`, {
      cookie: nina,
    });
    expect(noBuild.status).toBe(404);
    const pending = await at("https://gamma.forgeron.test/forgeron/start");
    const pendingFlow = first(pending.headers.get("set-cookie"));
    const pendingCode = (
      await at(pending.headers.get("location") ?? "", { cookie: tom })
    ).headers.get("location");
    await form(`${CONSOLE}/orgs/gamma/methods/forgeron`, { on: "off" }, nina);
    expect(await page("/orgs/gamma/settings", nina)).toContain("Turn on");
    expect(await (await at("https://gamma.forgeron.test/")).text()).not.toContain(
      "Continue with Forgeron",
    );
    expect((await at("https://gamma.forgeron.test/forgeron/start")).headers.get("location")).toBe(
      "/",
    );
    const late = await at(pendingCode ?? "", { cookie: pendingFlow });
    expect(late.status).toBe(400);
    expect(await late.text()).toContain("does not take Forgeron accounts");
    await form(`${CONSOLE}/orgs/gamma/methods/forgeron`, { on: "on" }, nina);
    expect(await (await at("https://gamma.forgeron.test/")).text()).toContain(
      "Continue with Forgeron",
    );
  });

  it("refuses a request it cannot trust", async () => {
    const ivy = await verifiedAccount("ivy", "Ivy", "ivy@delta.test");
    // No such Organization, or a malformed challenge: nothing is issued.
    const unknown = await at(
      `${CONSOLE}/authorize?org=nowhere&state=${"a".repeat(22)}&challenge=${"b".repeat(43)}`,
      { cookie: ivy },
    );
    expect(unknown.status).toBe(400);
    await form(`${CONSOLE}/orgs/new`, { name: "Delta", handle: "delta" }, ivy);
    const malformed = await at(`${CONSOLE}/authorize?org=delta&state=x&challenge=y`, {
      cookie: ivy,
    });
    expect(malformed.status).toBe(400);
    // Signed out: the passkey first, then back to the same request.
    const signedOut = await at(
      `${CONSOLE}/authorize?org=delta&state=${"a".repeat(22)}&challenge=${"b".repeat(43)}`,
    );
    expect(await signedOut.text()).toContain(
      `&quot;return&quot;:&quot;/authorize?org=delta`.replaceAll("&quot;", '"'),
    );
    // A callback without its flow cookie opens nothing.
    const bare = await at("https://delta.forgeron.test/forgeron/callback?code=x&state=y");
    expect(bare.status).toBe(400);
  });
});
