/**
 * The control plane in workerd: a developer's device creates an Organization through the API,
 * its hub and sign-in answer at once, its first admin is invited by mail; deleting it erases it
 * and its addresses answer 404.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { BUILD_KEY, notesBundle } from "../test/deploy.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

/** The operator's token of the tests, and a review key Forgeron added after its trust root. */
const OPERATOR = "operator-token-of-the-tests-0123456789abcdef";
const REVIEW = {
  id: "forgeron-review-test",
  role: "review",
  key: { alg: "ed25519", spki: "MCowBQYDK2VwAyEAL7GMksR4Isndr/TZoS5TrYyMmf7uB1nqocfWjpu63Xk=" },
  validFrom: "2026-12-01T00:00:00Z",
};

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const toBase64Url = (bytes: Uint8Array) =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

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
      SF_BACKUP_BUCKET: "BackupBucket",
      SF_BUILD: "BuildObject",
      SF_LOG: "LogObject",
    },
    text: {
      APP: "{}",
      SF_IDENTITY_CA_ID: "forgeron-identity-ca-test",
      SF_IDENTITY_CA_KEY: toBase64(pkcs8),
      SF_TRUST_ROOT: JSON.stringify(trustRoot("forgeron")),
      SF_AUTHORITIES: JSON.stringify([REVIEW]),
      SF_OPERATOR_TOKEN: OPERATOR,
      SF_RELEASE_ID: "forgeron-release-test",
      SF_RELEASE_KEY: BUILD_KEY,
      SF_LOG_KEY: BUILD_KEY,
      SF_BACKUP_KEY: toBase64(new Uint8Array(32).fill(7)),
    },
    loaders: ["LOADER"],
    entrypoints: { SF_SEAL: "SealService" },
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const ACCOUNT = "https://console.forgeron.test";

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

const page = (path: string, body: unknown, cookie?: string) =>
  at(`${ACCOUNT}${path}`, {
    method: "POST",
    headers: { origin: ACCOUNT, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(cookie === undefined ? {} : { cookie }),
  });

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

/** An account with a signed-in device: what `stackforge login` leaves on a laptop. */
async function developer(handle: string) {
  const options = (await (
    await page("/passkey/create/options", { handle, name: handle })
  ).json()) as {
    challenge: string;
    rpId: string;
  };
  const made = await create("ES256", {
    origin: ACCOUNT,
    rpId: options.rpId,
    challenge: options.challenge,
  });
  const created = await page("/passkey/create", { credential: made.response });
  const cookie = (created.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const sign = async (message: string) =>
    toBase64Url(
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "Ed25519" },
          pair.privateKey,
          new TextEncoder().encode(message),
        ),
      ),
    );
  const publicKey = toBase64Url(
    new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
  );
  const cli = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    at(`${ACCOUNT}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const started = (await (await cli("/v1/device/code", { name: "laptop", publicKey })).json()) as {
    deviceCode: string;
    userCode: string;
  };
  await at(`${ACCOUNT}/device/answer`, {
    method: "POST",
    cookie,
    headers: { origin: ACCOUNT, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: started.userCode, answer: "approve" }).toString(),
  });
  const issued = (await (
    await cli("/v1/device/token", {
      deviceCode: started.deviceCode,
      signature: await sign(`stackforge-device-token\n${started.deviceCode}`),
    })
  ).json()) as { identity: { subject: { device: { id: string } } } };
  const device = issued.identity.subject.device.id;
  /** A signed call of the CLI. */
  const call = async (path: string, body: unknown, signer = sign) => {
    const raw = JSON.stringify(body);
    const now = new Date().toISOString();
    const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
    const signature = await signer(`stackforge-call\nPOST ${path}\n${digest}\n${device}\n${now}`);
    const reply = await at(`${ACCOUNT}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-stackforge-device": device,
        "x-stackforge-at": now,
        "x-stackforge-signature": signature,
      },
      body: raw,
    });
    return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
  };
  return { call, sign };
}

const mails = async () =>
  (await (await worker.fetch("/__test/mail")).json()) as {
    org: string;
    to: string;
    text: string;
  }[];

describe("creating and deleting an Organization", () => {
  it("creates one through the API: its sign-in answers and its admin is invited", async () => {
    const lea = await developer("lea");
    const created = await lea.call("/v1/organizations/create", {
      handle: "moreau",
      name: "Moreau Studio",
      adminEmail: "claire@moreau.test",
    });
    expect(created).toMatchObject({
      status: 200,
      body: {
        ok: true,
        organization: { handle: "moreau", name: "Moreau Studio" },
        hub: "https://hub-moreau.forgeron.test/",
        invited: "claire@moreau.test",
      },
    });

    // Its sign-in answers at once; its hub, once the hub app is installed there.
    expect((await at("https://moreau.forgeron.test/")).status).toBe(200);
    expect((await at("https://hub-moreau.forgeron.test/")).status).toBe(404);

    // The first admin joins by the mailed link, into the admin team.
    const [mail] = await mails();
    expect(mail).toMatchObject({ org: "moreau", to: "claire@moreau.test" });
    const link = /https:\/\/moreau\.forgeron\.test\/invite\?token=\S+/.exec(mail?.text ?? "")?.[0];
    expect(link).toBeDefined();
    const join = await at(link ?? "");
    expect(join.status).toBe(200);
    expect(await join.text()).toContain("claire@moreau.test");

    expect((await lea.call("/v1/organizations/list", {})).body).toMatchObject({
      ok: true,
      organizations: [{ handle: "moreau" }],
    });
  });

  it("refuses reserved, taken and malformed handles, and unsigned calls", async () => {
    const noa = await developer("noa");
    const make = (handle: string) =>
      noa.call("/v1/organizations/create", { handle, name: "X", adminEmail: "a@b.test" });
    expect((await make("hub")).body).toEqual({ ok: false, reason: "reserved_handle" });
    expect((await make("moreau")).body).toEqual({ ok: false, reason: "handle_taken" });
    expect((await make("Not a handle")).body).toEqual({ ok: false, reason: "invalid_handle" });
    // A hyphen would read as `<app>-<org>`.
    expect((await make("moreau-studio")).body).toEqual({ ok: false, reason: "invalid_handle" });
    expect((await make("ui")).body).toEqual({ ok: false, reason: "reserved_handle" });
    // The owner `stackforge create` writes before its person signs in.
    expect((await make("local")).body).toEqual({ ok: false, reason: "reserved_handle" });
    // The company's own Organization takes its name: `forgeron` is not kept (Ely, 2026-12-18).
    expect((await make("forgeron")).body).toMatchObject({ ok: true });
    // A body signed by another key, or changed after signing, is refused.
    const other = await developer("other");
    expect((await noa.call("/v1/organizations/list", {}, other.sign)).status).toBe(401);
    // Somebody else's Organization cannot be deleted.
    expect((await noa.call("/v1/organizations/delete", { handle: "moreau" })).body).toEqual({
      ok: false,
      reason: "unknown_organization",
    });
    // An address of no Organization answers 404.
    expect((await at("https://hub-nobody.forgeron.test/")).status).toBe(404);
  });

  it("deletes one: its addresses answer 404 and its handle is free again", async () => {
    const sam = await developer("sam");
    await sam.call("/v1/organizations/create", {
      handle: "dupont",
      name: "Dupont",
      adminEmail: "max@dupont.test",
    });
    await mails();
    expect((await sam.call("/v1/organizations/delete", { handle: "dupont" })).body).toEqual({
      ok: true,
    });
    expect((await at("https://hub-dupont.forgeron.test/")).status).toBe(404);
    expect((await at("https://dupont.forgeron.test/")).status).toBe(404);
    expect((await sam.call("/v1/organizations/list", {})).body).toEqual({
      ok: true,
      organizations: [],
    });
    expect(
      (
        await sam.call("/v1/organizations/create", {
          handle: "dupont",
          name: "Dupont",
          adminEmail: "max@dupont.test",
        })
      ).body,
    ).toMatchObject({ ok: true });
  });

  it("backs up and restores one for its owner, who confirms it by its handle", async () => {
    const ida = await developer("ida");
    const eva = await developer("eva");
    await ida.call("/v1/organizations/create", {
      handle: "berger",
      name: "Berger",
      adminEmail: "jo@berger.test",
    });
    await mails();
    const handle = "berger";
    const path = (action: string) => `/v1/organizations/${action}`;
    expect((await ida.call(path("backups"), { handle })).body).toEqual({ ok: true, backups: [] });
    const taken = (await ida.call(path("backup"), { handle })).body as { key: string };
    expect(taken).toMatchObject({ ok: true, apps: 0 });

    // Not the owner's: as if there were none, for every call.
    for (const action of ["backups", "backup", "restore"])
      expect(
        (await eva.call(path(action), { handle, backup: taken.key, confirm: handle })).body,
      ).toEqual({ ok: false, reason: "unknown_organization" });

    const restore = async (body: Record<string, unknown>) =>
      (await ida.call(path("restore"), { handle, ...body })).body;
    expect(await restore({ backup: taken.key })).toEqual({ ok: false, reason: "not_confirmed" });
    expect(await restore({ backup: "moreau/x.sfb", confirm: handle })).toEqual({
      ok: false,
      reason: "unknown_backup",
    });
    const restored = await restore({ backup: taken.key, confirm: handle });
    expect(restored).toEqual({ ok: true, apps: 0, before: expect.any(String) });
    expect((await ida.call(path("backups"), { handle })).body).toMatchObject({
      ok: true,
      backups: [{ key: restored["before"], apps: [], files: 0 }, { key: taken.key }],
    });

    // The operator does the same for any Organization.
    const operator = async (action: string, body: unknown) => {
      const reply = await at(`${ACCOUNT}/v1/operator/organizations/${action}`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
    };
    expect((await operator("backups", { handle })).body["backups"]).toHaveLength(2);
    expect((await operator("backups", { handle: "nobody" })).status).toBe(404);
    expect((await operator("restore", { handle, backup: taken.key })).body).toEqual({
      ok: false,
      reason: "not_confirmed",
    });
  });

  it("releases a system app through Builds and the Seal, and installs it in every Organization", async () => {
    const operator = async (path: string, body: unknown, token = OPERATOR) => {
      const reply = await at(`${ACCOUNT}/v1/operator/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
    };
    expect((await operator("reconcile", {}, "wrong")).status).toBe(401);
    const ana = await developer("ana");
    await ana.call("/v1/organizations/create", {
      handle: "berger",
      name: "Berger",
      adminEmail: "ana@berger.test",
    });
    await mails();
    expect(
      (await operator("system-apps/release", { app: "lea.notes", source: "" })).body,
    ).toMatchObject({ ok: false });
    const source = toBase64(await notesBundle("0.1.0", "forgeron.hub"));
    const started = await operator("system-apps/release", { app: "forgeron.hub", source });
    expect(started.body).toMatchObject({ ok: true });
    let release: Record<string, unknown> = {};
    for (let i = 0; i < 100; i += 1) {
      const status = await operator("system-apps/status", { build: started.body.build });
      release = status.body.release as Record<string, unknown>;
      if (release.state !== "building") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(release).toMatchObject({ app: "forgeron.hub", state: "released", version: "0.1.0" });
    // The release installed it in Berger, which already trusted the review key from its birth.
    const again = await operator("reconcile", { handle: "berger" });
    expect(again.body.organizations).toEqual([
      { handle: "berger", trusted: [], apps: [{ app: "forgeron.hub", outcome: "already-live" }] },
    ]);
    // A new Organization gets it at once.
    await ana.call("/v1/organizations/create", {
      handle: "carre",
      name: "Carré",
      adminEmail: "ana@carre.test",
    });
    await mails();
    expect((await operator("reconcile", { handle: "carre" })).body.organizations).toEqual([
      { handle: "carre", trusted: [], apps: [{ app: "forgeron.hub", outcome: "already-live" }] },
    ]);
  });
  it("mints smoke sessions for a smokeci* Organization only", async () => {
    const operator = async (body: unknown) => {
      const reply = await at(`${ACCOUNT}/v1/operator/smoke-sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
    };
    const ana = await developer("smoker");
    for (const handle of ["realorg"])
      await ana.call("/v1/organizations/create", {
        handle,
        name: handle,
        adminEmail: `ana@${handle}.test`,
      });
    await mails();
    expect((await operator({ handle: "realorg", apps: [] })).body).toMatchObject({ ok: false });
    expect((await operator({ handle: "smokeno", apps: [] })).body).toMatchObject({ ok: false });
    // The test Organization makes itself on first use.
    const minted = await operator({ handle: "smokeci", apps: ["forgeron.hub", "lea.absent"] });
    expect(minted.body).toMatchObject({ ok: true });
    // Only an installed app gets a session.
    expect(Object.keys(minted.body.tokens as object)).not.toContain("lea.absent");
    // Asked again, it is the same Organization, not one made anew.
    expect((await operator({ handle: "smokeci", apps: [] })).body).toMatchObject({ ok: true });
  });
  it("makes an Organization again, with the same name, owner and an invitation", async () => {
    const ana = await developer("again");
    await ana.call("/v1/organizations/create", {
      handle: "encore",
      name: "Encore",
      adminEmail: "ana@encore.test",
    });
    await mails();
    const reply = await at(`${ACCOUNT}/v1/operator/organizations/recreate`, {
      method: "POST",
      headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
      body: JSON.stringify({ handle: "encore", adminEmail: "ana@encore.test" }),
    });
    expect(await reply.json()).toMatchObject({ ok: true, handle: "encore" });
    const listed = await ana.call("/v1/organizations/list", {});
    expect(JSON.stringify(listed)).toContain("Encore");
    const unknown = await at(`${ACCOUNT}/v1/operator/organizations/recreate`, {
      method: "POST",
      headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
      body: JSON.stringify({ handle: "nowhere" }),
    });
    expect(unknown.status).toBe(404);
  });
  it("releases a base app: installed where ticked, then updated there and only there", async () => {
    const operator = async (path: string, body: unknown) => {
      const reply = await at(`${ACCOUNT}/v1/operator/${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
    };
    const ana = await developer("base");
    await ana.call("/v1/organizations/create", {
      handle: "avant",
      name: "Avant",
      adminEmail: "ana@avant.test",
    });
    await mails();
    const source = toBase64(await notesBundle("0.2.0", "forgeron.tasks"));
    const started = await operator("system-apps/release", { app: "forgeron.tasks", source });
    expect(started.body).toMatchObject({ ok: true });
    for (let i = 0; i < 100; i += 1) {
      const status = await operator("system-apps/status", { build: started.body.build });
      if ((status.body.release as { state: string }).state !== "building") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // A release of a base app installs nowhere: Avant was made before it.
    const avant = (await operator("reconcile", { handle: "avant" })).body.organizations as {
      apps: { app: string }[];
    }[];
    expect(avant[0]?.apps.map((a) => a.app)).not.toContain("forgeron.tasks");
    // Made after it, an Organization with the Essentials ticked has it.
    await ana.call("/v1/organizations/create", {
      handle: "apres",
      name: "Après",
      adminEmail: "ana@apres.test",
    });
    await mails();
    const listed = await operator("system-apps/list", {});
    expect(listed.body.apps).toEqual(
      expect.arrayContaining([expect.objectContaining({ app: "forgeron.tasks" })]),
    );

    const release = async (version: string, permissions: Record<string, unknown> = {}) => {
      const next = toBase64(await notesBundle(version, "forgeron.tasks", permissions));
      const build = (await operator("system-apps/release", { app: "forgeron.tasks", source: next }))
        .body.build;
      for (let i = 0; i < 100; i += 1) {
        const status = await operator("system-apps/status", { build });
        const { state } = status.body.release as { state: string };
        if (state !== "building") return state;
        await new Promise((r) => setTimeout(r, 50));
      }
      return "building";
    };
    const tasksIn = async (handle: string) => {
      const reply = (await operator("reconcile", { handle })).body.organizations as {
        apps: { app: string; outcome: string }[];
      }[];
      return reply[0]?.apps.find((a) => a.app === "forgeron.tasks")?.outcome;
    };
    // A new version reaches the Organization that has the app, by the release itself.
    expect(await release("0.3.0")).toBe("released");
    expect(await tasksIn("apres")).toBe("already-live");
    expect(await tasksIn("avant")).toBeUndefined();
    // One that asks for more access waits for an admin.
    expect(
      await release("0.4.0", { "email.send": { level: "sensitive", why: "Sends reminders." } }),
    ).toBe("released");
    expect(await tasksIn("apres")).toBe("waiting-approval");
    expect(await tasksIn("avant")).toBeUndefined();
  });
});
