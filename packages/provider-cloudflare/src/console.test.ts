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

describe("the console, without the CLI", () => {
  it("names every field of the sign-up with a line of help", async () => {
    const welcome = await (await at(`${CONSOLE}/`)).text();
    expect(welcome).toContain('href="/sign-up"');
    const signUpPage = await (await at(`${CONSOLE}/sign-up`)).text();
    for (const label of ["Username", "Full name", "Work email"])
      expect(signUpPage).toContain(`>${label}</label>`);
    expect(signUpPage).toContain('class="fg-field-hint"');
    expect(signUpPage).toContain('class="fg-stepsbar"');
    expect(signUpPage).toContain("Create a passkey and continue");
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
    expect(newOrg).toContain(">Organization name</label>");
    expect(newOrg).toContain(".forgeron.test</span>");

    const refused = await form(`${CONSOLE}/orgs/new`, { name: "Admin", handle: "admin" }, cookie);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("kept for Forgeron Cloud itself");

    // Created: straight to its invitation, the name already typed.
    const created = await form(`${CONSOLE}/orgs/new`, { name: "Acme", handle: "acme" }, cookie);
    expect(created.status).toBe(303);
    const invite = new URL(created.headers.get("location") ?? "");
    expect(invite.origin).toBe("https://acme.forgeron.test");
    expect(invite.pathname).toBe("/invite");
    const invitePage = await (await at(invite.toString())).text();
    expect(invitePage).toContain('value="Léa Moreau"');

    // Before joining, the console offers it.
    expect(await page("/orgs/acme", cookie)).toContain("Join as admin");
    const joined = await form("https://acme.forgeron.test/invite", {
      token: invite.searchParams.get("token") ?? "",
      name: "Léa Moreau",
    });
    expect(joined.status).toBe(200);
    expect(joined.headers.get("set-cookie")).toMatch(/^__Host-sf_org=/);
    // Signed in to the Organization, with no hub yet: the way back to the console.
    const orgCookie = (joined.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const signedIn = await (await at("https://acme.forgeron.test/", { cookie: orgCookie })).text();
    expect(signedIn).toContain("https://console.forgeron.test/orgs/acme");

    let acme = await page("/orgs/acme", cookie);
    expect(acme).not.toContain("Join as admin");
    expect(acme).toContain("lea@acme.test");
    expect(acme).toContain(">Admin</span>");
    expect(acme).toContain("No app yet");
    expect(acme).toContain("build service is not deployed yet");
    expect(acme).toContain("acme.forgeron.test");
    expect(await page("/", cookie)).toContain('href="/orgs/acme"');

    // A member invited by mail.
    const invited = await form(
      `${CONSOLE}/orgs/acme/invite`,
      { email: "Sam@Acme.test", role: "member" },
      cookie,
    );
    expect(invited.headers.get("location")).toBe("/orgs/acme?invited=sam%40acme.test");
    const mail = (await mails()).find((m) => m.to === "sam@acme.test");
    expect(mail?.text).toContain("Léa Moreau (@lea) invited you to Acme");
    const link = /(https:\/\/acme\.forgeron\.test\/invite\?token=\S+)/.exec(mail?.text ?? "")?.[1];
    expect(link).toBeDefined();
    acme = await page("/orgs/acme", cookie);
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
    acme = await page("/orgs/acme", cookie);
    expect(acme).not.toContain("Invitations waiting");
    const sam = /name="person" value="(per_[^"]+)"/.exec(acme)?.[1] ?? "";
    expect(sam).not.toBe("");

    // Disabled, then enabled again; the last admin and yourself cannot be disabled.
    await form(`${CONSOLE}/orgs/acme/members/disable`, { person: sam }, cookie);
    expect(await page("/orgs/acme", cookie)).toContain(">Disabled</span>");
    await form(`${CONSOLE}/orgs/acme/members/enable`, { person: sam }, cookie);
    expect(await page("/orgs/acme", cookie)).not.toContain(">Disabled</span>");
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
    expect(join.headers.get("location")).toMatch(/^https:\/\/beta\.forgeron\.test\/invite\?token=/);
  });
});
