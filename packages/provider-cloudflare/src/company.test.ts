/**
 * Sign-in with the company's own accounts, at the front door of the cloud in workerd: the way to
 * the company's service and back, who it lets in, and what is left when it is the only way in.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { bundle, entryOf } from "../test/bundle.ts";
import { COMPANY_CLIENT, COMPANY_ISSUER, type CompanyCode } from "../test/company-service.ts";
import { create, get } from "../test/authenticator.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const SIGN_IN = "https://acme.forgeron.test";
const SET = {
  do: "set",
  issuer: COMPANY_ISSUER,
  client_id: COMPANY_CLIENT.id,
  client_secret: COMPANY_CLIENT.secret,
  name: "Acme",
  by_address: true,
};

let worker: Workerd;
const org = async (method: string, ...args: unknown[]): Promise<any> => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};
const change = (body: object) => org("changeCompany", body, "acct_owner");
const at = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": `${SIGN_IN}${path}`,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });
const cookies = (reply: Response) => reply.headers.getSetCookie().map((c) => c.split(";")[0] ?? "");
const post = (path: string, body: object, headers: Record<string, string> = {}) =>
  at(path, {
    method: "POST",
    headers: { origin: SIGN_IN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf([]) }),
      SF_DOMAIN: "forgeron.test",
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["LOADER"],
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

beforeEach(async () => {
  await change({ do: "remove" });
  await change(SET);
});

let people = 0;
/** A member of their own for each test. */
const member = async () => {
  people += 1;
  const email = `p${people}@acme.test`;
  return {
    email,
    sub: `u-${people}`,
    id: (await org("addPerson", { name: "P", email })) as string,
  };
};

/** Leaves for the company, and gives what comes back once they proved `claims` there. */
const leave = async (claims: Record<string, unknown>, query = "") => {
  const start = await at(`/company/start?${query}`);
  expect(start.status).toBe(302);
  const to = new URL(start.headers.get("location") ?? "");
  const asked = (name: string) => to.searchParams.get(name) ?? "";
  const code: CompanyCode = {
    nonce: asked("nonce"),
    challenge: asked("code_challenge"),
    redirect: asked("redirect_uri"),
    claims,
  };
  const back = new URLSearchParams({ state: asked("state"), code: JSON.stringify(code) });
  return { to, back, cookie: cookies(start)[0] ?? "" };
};
const signIn = async (claims: Record<string, unknown>, query = "") => {
  const { back, cookie } = await leave(claims, query);
  return at(`/company/callback?${back}`, { cookie });
};
const whoIs = async (reply: Response) => {
  const token = cookies(reply).find((c) => c.startsWith("__Host-sf_org="));
  return token === undefined
    ? null
    : org("whoIs", token.slice("__Host-sf_org=".length), "acme.forgeron.test");
};
const proven = (who: { email: string; sub: string }) => ({
  sub: who.sub,
  email: who.email,
  email_verified: true,
});

it("tells its owner the address to declare, and never the secret", async () => {
  expect(await org("companySignIn")).toEqual({
    company: {
      issuer: COMPANY_ISSUER,
      client_id: "stackforge",
      name: "Acme",
      domain: null,
      by_address: true,
      required: false,
      assistants: false,
      people: 0,
      refusal: null,
    },
    redirect: `${SIGN_IN}/company/callback`,
    directory: null,
    directory_address: `${SIGN_IN}/scim/v2`,
    assistant_address: SIGN_IN,
  });
});

it.each([
  ["an address that is no issuer", { issuer: "https://nobody.example" }, "Nothing that signs"],
  ["a private address", { issuer: "https://id.internal" }, "public name"],
  ["no https", { issuer: "http://id.acme.example" }, "public name"],
  ["Google without its domain", { issuer: "https://accounts.google.com" }, "main domain"],
])("refuses %s, and keeps what was there", async (_name, given, why) => {
  expect((await change({ ...SET, ...given })).refused).toContain(why);
  expect((await org("companySignIn")).company.issuer).toBe(COMPANY_ISSUER);
});

it("signs a member in by their address the first time, then by their account", async () => {
  const ana = await member();
  const page = await (await at("/?app=hello&return=%2Fx")).text();
  expect(page).toContain("Continue with Acme");
  expect(page).toContain("/company/start?app=hello&amp;return=%2Fx");

  const { to, back, cookie } = await leave(proven(ana), "app=hello&return=%2Fx");
  expect(to.origin + to.pathname).toBe(`${COMPANY_ISSUER}/authorize`);
  expect(to.searchParams.get("redirect_uri")).toBe(`${SIGN_IN}/company/callback`);
  const signed = await at(`/company/callback?${back}`, { cookie });
  expect(signed.headers.get("location")).toBe("/?app=hello&return=%2Fx");
  expect(await whoIs(signed)).toMatchObject({ email: ana.email });

  // The code is spent, and so is the cookie of the way there.
  const again = await at(`/company/callback?${back}`, { cookie });
  expect(again.status).toBe(400);
  expect(await whoIs(again)).toBeNull();

  // Renamed at the company, even to somebody else's address: still the same member.
  const bob = await member();
  const renamed = await signIn({ ...proven(ana), email: bob.email });
  expect(await whoIs(renamed)).toMatchObject({ email: ana.email });
  expect((await org("companySignIn")).company.people).toBe(1);
});

it("lets nobody take a member's place by their address", async () => {
  const ana = await member();
  const refused = async (claims: Record<string, unknown>, why: string) => {
    const reply = await signIn(claims);
    expect(reply.status).toBe(400);
    expect(await reply.text()).toContain(why);
    expect(await whoIs(reply)).toBeNull();
  };
  await refused({ ...proven(ana), email_verified: false }, "is not a member");
  await refused({ ...proven(ana), email: "stranger@acme.test" }, "is not a member");
  await refused({ ...proven(ana), aud: "another-application" }, "cannot be trusted");
  await refused({ ...proven(ana), nonce: "of-another-sign-in" }, "cannot be trusted");
  expect((await org("companySignIn")).company.refusal).toMatchObject({ why: "nonce" });
  expect(await whoIs(await signIn(proven(ana)))).toMatchObject({ email: ana.email });
  expect((await org("companySignIn")).company.refusal).toBeNull();
  await refused({ ...proven(ana), sub: "someone-else" }, "another account of your company");

  const bob = await member();
  await change({ ...SET, by_address: false });
  await refused(proven(bob), "is not a member");
  await org("setActive", ana.id, false);
  await refused(proven(ana), "is not a member");
});

it("knows whom the company's directory named, whatever their address", async () => {
  const ana = await member();
  const given = await change({ do: "directory", on: true });
  const listed = async (sub: string) =>
    at(`/scim/v2/Users/${ana.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${given.directory_token}` },
      body: JSON.stringify({ Operations: [{ op: "add", path: "externalId", value: sub }] }),
    });
  await change({ ...SET, by_address: false });
  expect(await whoIs(await signIn(proven(ana)))).toBeNull();
  expect((await listed(ana.sub)).status).toBe(200);
  expect(await whoIs(await signIn({ sub: ana.sub }))).toMatchObject({ email: ana.email });
  // Hired again, with a new account at the company: the old one is nobody's.
  await listed(`${ana.sub}-again`);
  expect(await whoIs(await signIn({ sub: `${ana.sub}-again` }))).toMatchObject({
    email: ana.email,
  });
  expect(await whoIs(await signIn({ sub: ana.sub }))).toBeNull();
});

it("comes back only to the browser that left", async () => {
  const ana = await member();
  const mine = await leave(proven(ana));
  const other = await leave(proven(ana));
  const crossed = await at(`/company/callback?${mine.back}`, { cookie: other.cookie });
  expect(await crossed.text()).toContain("took too long");
  const bare = await at(`/company/callback?${mine.back}`);
  expect(await bare.text()).toContain("took too long");
  const denied = new URLSearchParams({
    state: mine.back.get("state") ?? "",
    error: "access_denied",
  });
  const no = await at(`/company/callback?${denied}`, { cookie: mine.cookie });
  expect(await no.text()).toContain("did not let you through");
});

it("leaves only the passkeys of admins when it is required", async () => {
  const [ana, root] = [await member(), await member()];
  await org("addToTeam", root.id, "admin");
  const party = { origin: SIGN_IN, rpId: "acme.forgeron.test" };
  const passkeyOf = async (person: string) => {
    const { token } = (await org("startSession", person, "email_code")) as { token: string };
    const cookie = `__Host-sf_org=${token}`;
    const options = await (await post("/passkey/register/options", {}, { cookie })).json();
    const made = await create("ES256", { ...party, ...(options as { challenge: string }) });
    await post("/passkey/register", { credential: made.response }, { cookie });
    return async () => {
      const asked = (await (await post("/passkey/sign-in/options", {})).json()) as {
        challenge: string;
      };
      const credential = await get(made.passkey, { ...party, challenge: asked.challenge });
      return (await post("/passkey/sign-in", { credential })).json();
    };
  };
  const [anas, roots] = [await passkeyOf(ana.id), await passkeyOf(root.id)];
  const sent = await org("requestCode", ana.email);
  expect(await anas()).toMatchObject({ ok: true });

  expect(await change({ do: "require", on: true })).toBeNull();
  const page = await (await at("/")).text();
  expect(page).toContain("Continue with Acme");
  expect(page).not.toContain("Send me a code");
  expect(await org("requestCode", ana.email)).toBeNull();
  expect(await org("signInWithCode", ana.email, sent.code)).toMatchObject({ ok: false });
  expect(await anas()).toEqual({ ok: false, reason: "company_only" });
  expect(await roots()).toMatchObject({ ok: true });
  expect(await whoIs(await signIn(proven(ana)))).toMatchObject({ email: ana.email });

  // Its secret changed: it stays required.
  await change(SET);
  expect(await anas()).toMatchObject({ ok: false });
  await change({ do: "require", on: false });
  expect(await anas()).toMatchObject({ ok: true });
});

it("brings in who was invited, by the link or by the address", async () => {
  await change({ do: "require", on: true });
  const inviter = await member();
  const invite = (email: string) =>
    org("invite", email, [], inviter.id) as Promise<{ token: string }>;
  const { token } = await invite("lea@acme.test");
  const page = await (await at(`/invite?token=${token}`)).text();
  expect(page).toContain(`/company/start?invitation=${token}`);
  expect(page).not.toContain('action="/invite"');
  // The link was mailed to her: her company may name her by another address.
  const lea = { sub: "lea", email: "l.roux@acme.test", email_verified: true, name: "Léa Roux" };
  const joined = await whoIs(await signIn(lea, `invitation=${token}`));
  expect(joined).toMatchObject({ email: "lea@acme.test", name: "Léa Roux" });
  // Used once.
  const late = await signIn({ ...lea, sub: "tom", email: "t@acme.test" }, `invitation=${token}`);
  expect(await late.text()).toContain("is not a member");

  await invite("max@acme.test");
  const max = await signIn({ sub: "max", email: "Max@acme.test", email_verified: true });
  expect(await whoIs(max)).toMatchObject({ email: "max@acme.test" });
});

/** An application of the company, known by its description, or by an id nobody told us of. */
const CLIENT = "claude-of-acme";
let approvals = 0;
const approve = async (claims: Record<string, unknown>, fields: Record<string, string> = {}) => {
  approvals += 1;
  const said = { aud: SIGN_IN, client_id: CLIENT, jti: `a-${approvals}`, ...claims };
  return exchange((await org("runForTest", said)) as string, fields);
};
const exchange = async (
  assertion: string,
  fields: Record<string, string> = {},
): Promise<Record<string, any>> => {
  const reply = await at("/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      client_id: CLIENT,
      assertion,
      ...fields,
    }).toString(),
  });
  return { status: reply.status, ...((await reply.json()) as object) };
};
const listTools = async (bearer: string) =>
  (
    await at("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  ).status;

it("lets in an assistant the company approved, without a consent screen", async () => {
  const metadata = async (): Promise<any> =>
    (await at("/.well-known/oauth-authorization-server")).json();
  const grant = "urn:ietf:params:oauth:grant-type:jwt-bearer";
  const ana = await member();
  expect((await metadata()).grant_types_supported).not.toContain(grant);
  expect(await approve(proven(ana))).toMatchObject({
    status: 400,
    error: "unsupported_grant_type",
  });

  await change({ do: "assistants", on: true });
  expect(await metadata()).toMatchObject({
    grant_types_supported: ["authorization_code", "refresh_token", grant],
    authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"],
  });
  const first = await approve(proven(ana), { resource: `${SIGN_IN}/mcp` });
  expect(first).toMatchObject({ status: 200, token_type: "Bearer", expires_in: 3600 });
  expect(first).not.toHaveProperty("refresh_token");
  expect(await listTools(first.access_token)).toBe(200);

  // Approved again an hour later: the same connection.
  const second = await approve(proven(ana));
  expect(await listTools(second.access_token)).toBe(200);
  const connections = await org("mcpConnections", ana.id);
  expect(connections).toMatchObject([{ client: CLIENT, person: ana.id }]);

  // Ended by the member: its tokens stop.
  await org("revokeMcpConnection", connections[0].id);
  expect(await listTools(second.access_token)).toBe(401);
  const third = await approve(proven(ana));
  expect(await listTools(third.access_token)).toBe(200);

  await org("setActive", ana.id, false);
  expect(await listTools(third.access_token)).toBe(401);
  expect(await approve(proven(ana))).toMatchObject({ error: "invalid_grant" });
});

it("takes an approval once, for this address, this application and a member", async () => {
  await change({ do: "assistants", on: true });
  const ana = await member();
  const said = { aud: SIGN_IN, client_id: CLIENT, jti: "once", ...proven(ana) };
  const assertion = (await org("runForTest", said)) as string;
  expect(await exchange(assertion)).toMatchObject({ status: 200 });
  expect(await exchange(assertion)).toMatchObject({
    error: "invalid_grant",
    error_description: "this approval was used already",
  });
  for (const [claims, fields, error] of [
    [{ aud: "https://other.forgeron.test" }, {}, "invalid_grant"],
    [{ client_id: "another" }, {}, "invalid_grant"],
    // The identity token of a sign-in.
    [{ client_id: undefined }, {}, "invalid_grant"],
    [{}, { resource: "https://other.forgeron.test/mcp" }, "invalid_target"],
    [{ sub: "x", email: "stranger@acme.test" }, {}, "invalid_grant"],
    [{ sub: "x", email_verified: false }, {}, "invalid_grant"],
  ] as const)
    expect(await approve({ ...proven(ana), ...claims }, fields)).toMatchObject({
      status: 400,
      error,
    });
});

it("ends what the company approved with its approval, or with its service", async () => {
  const ana = await member();
  for (const end of [{ do: "assistants", on: false }, { do: "remove" }]) {
    await change(SET);
    await change({ do: "assistants", on: true });
    // A new secret for the same service changes nothing.
    await change(SET);
    const { access_token: token } = await approve(proven(ana));
    expect(await listTools(token)).toBe(200);
    await change(end);
    expect(await listTools(token)).toBe(401);
  }
  expect((await change({ do: "assistants", on: true })).refused).toContain("first");
});
