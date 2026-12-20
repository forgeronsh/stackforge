import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyIdentityCertificate, type TrustRoot } from "@stackforge/contracts/trust";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { bundle, entryOf, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const hello = join(root, "examples/hello");
let worker: Workerd;
let trustRoot: TrustRoot;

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
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", ca.publicKey)) as ArrayBuffer);
  trustRoot = {
    format: "stackforge.trust-root/1",
    version: 1,
    issuedAt: "2026-01-01T00:00:00Z",
    expiresAt: "2030-01-01T00:00:00Z",
    authorities: [
      {
        id: "forgeron-identity-ca-test",
        role: "identity-ca",
        key: { alg: "ed25519", spki: toBase64(spki) },
        validFrom: "2026-01-01T00:00:00Z",
      },
    ],
    logs: [],
  };
  const files = [
    join(hello, "app.ts"),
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
      SF_ACCOUNTS: "AccountsObject",
    },
    text: {
      APP: await bundle({ "sf-entry": entryOf(files) }),
      SF_IDENTITY_CA_ID: "forgeron-identity-ca-test",
      SF_IDENTITY_CA_KEY: toBase64(pkcs8),
    },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const ACCOUNT = "https://console.forgeron.test";

const at = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string>),
      "x-test-url": `${ACCOUNT}${path}`,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

/** A page's call from its own address. */
const call = (path: string, body: unknown, cookie?: string) =>
  at(path, {
    method: "POST",
    headers: { origin: ACCOUNT, "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(cookie === undefined ? {} : { cookie }),
  });

const form = (path: string, fields: Record<string, string>, cookie?: string, origin = ACCOUNT) =>
  at(path, {
    method: "POST",
    headers: { origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
    ...(cookie === undefined ? {} : { cookie }),
  });

/** The CLI's calls: no origin, no cookie. */
const cli = async (path: string, body: unknown) => {
  const reply = await at(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
};

/** A workstation: the Ed25519 key `stackforge login` makes. */
async function device() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = toBase64Url(
    new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
  );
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
  return { publicKey, sign };
}

/** The code of the last mail sent to `to`. */
async function codeSentTo(to: string): Promise<string> {
  const mails = (await (await worker.fetch("/__test/mail")).json()) as {
    to: string;
    text: string;
  }[];
  const mail = mails.filter((m) => m.to === to).at(-1);
  return /: (\d{6})\n/.exec(mail?.text ?? "")?.[1] ?? "";
}

async function signUp(handle: string, name: string): Promise<string> {
  const email = `${handle}@example.test`;
  const options = (await (
    await call("/passkey/create/options", { handle, name, email })
  ).json()) as {
    challenge: string;
    rpId: string;
  };
  expect(options.rpId).toBe("console.forgeron.test");
  const made = await create("ES256", {
    origin: ACCOUNT,
    rpId: options.rpId,
    challenge: options.challenge,
  });
  const created = await call("/passkey/create", { credential: made.response });
  expect(created.status).toBe(200);
  const set = created.headers.get("set-cookie") ?? "";
  expect(set).toMatch(/^__Host-sf_account=.+; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  const cookie = set.split(";")[0] ?? "";
  // The address comes next: its code was mailed at once.
  expect(await (await at("/", { cookie })).text()).toContain("Check your mail");
  const verified = await form("/email/verify", { code: await codeSentTo(email) }, cookie);
  expect(verified.status).toBe(303);
  expect(verified.headers.get("location")).toBe("/orgs/new");
  return cookie;
}

describe("the developer account and stackforge login", () => {
  it("creates an account with a passkey, and keeps a handle to one account", async () => {
    const cookie = await signUp("lea", "Léa Moreau");
    const home = await at("/account", { cookie });
    expect(await home.text()).toContain("@lea");
    expect(home.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(
      await (await call("/passkey/create/options", { handle: "lea", name: "Other" })).json(),
    ).toMatchObject({
      ok: false,
      reason: "handle_taken",
    });
    // Another site cannot create one.
    expect(
      (
        await at("/passkey/create/options", {
          method: "POST",
          headers: { origin: "https://evil.test", "content-type": "application/json" },
          body: JSON.stringify({ handle: "eve", name: "Eve" }),
        })
      ).status,
    ).toBe(403);
  });

  it("signs a device in by its code, and its key gets a 7-day Identity certificate", async () => {
    const cookie = await signUp("noa", "Noa");
    const laptop = await device();
    const started = await cli("/v1/device/code", {
      name: "Noa's laptop",
      publicKey: laptop.publicKey,
    });
    expect(started.status).toBe(200);
    const { deviceCode, userCode, interval, verificationUri } = started.body as {
      deviceCode: string;
      userCode: string;
      interval: number;
      verificationUri: string;
    };
    expect(userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
    expect(interval).toBe(5);
    expect(verificationUri).toBe(`${ACCOUNT}/device`);

    const poll = async (key = laptop) =>
      cli("/v1/device/token", {
        deviceCode,
        signature: await key.sign(`stackforge-device-token\n${deviceCode}`),
      });
    expect((await poll()).body).toEqual({ ok: false, reason: "authorization_pending" });
    expect((await poll()).body).toEqual({ ok: false, reason: "slow_down" });
    // Somebody else's key gets nothing from this code.
    expect((await poll(await device())).body).toEqual({ ok: false, reason: "bad_proof" });

    // In the browser: the code, typed with a dash and in lower case, then approved.
    expect((await form("/device", { code: userCode }, cookie, "https://evil.test")).status).toBe(
      403,
    );
    const typed = `${userCode.slice(0, 4)}-${userCode.slice(4)}`.toLowerCase();
    const confirm = await form("/device", { code: typed }, cookie);
    expect(await confirm.text()).toContain("Sign in Noa&#x27;s laptop?");
    const done = await form("/device/answer", { code: userCode, answer: "approve" }, cookie);
    expect(await done.text()).toContain("Device signed in");

    const issued = await poll();
    expect(issued.status).toBe(200);
    const certificate = Uint8Array.from(atob(String(issued.body.certificate)), (c) =>
      c.charCodeAt(0),
    );
    const checked = await verifyIdentityCertificate(
      certificate,
      trustRoot,
      new Date().toISOString(),
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const identity = checked.certificate.identity;
    expect(identity.subject).toMatchObject({ kind: "person", handle: "noa", name: "Noa" });
    expect((Date.parse(identity.expiresAt) - Date.parse(identity.issuedAt)) / 1000).toBe(
      7 * 24 * 60 * 60,
    );
    expect(toBase64Url(checked.certificate.publicKey)).toBe(laptop.publicKey);
    expect(issued.body.identity).toEqual(identity);
    // The code is spent.
    expect((await poll()).body).toEqual({ ok: false, reason: "invalid_grant" });
    expect(await (await at("/developer/keys", { cookie })).text()).toContain("Noa&#x27;s laptop");

    // Renewed by the device alone, while it holds its key; a stale or foreign signature fails.
    const id = identity.subject.kind === "person" ? identity.subject.device.id : "";
    const now = new Date().toISOString();
    const renewed = await cli("/v1/identity/renew", {
      device: id,
      at: now,
      signature: await laptop.sign(`stackforge-identity-renew\n${id}\n${now}`),
    });
    expect(renewed.status).toBe(200);
    expect(renewed.body.identity).toMatchObject({ subject: { device: { id } } });
    const old = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    expect(
      (
        await cli("/v1/identity/renew", {
          device: id,
          at: old,
          signature: await laptop.sign(`stackforge-identity-renew\n${id}\n${old}`),
        })
      ).body,
    ).toEqual({ ok: false, reason: "bad_proof" });
    // A revocation signature cannot renew.
    expect(
      (
        await cli("/v1/identity/renew", {
          device: id,
          at: now,
          signature: await laptop.sign(`stackforge-device-revoke\n${id}\n${now}`),
        })
      ).body,
    ).toEqual({ ok: false, reason: "bad_proof" });

    // stackforge logout: the device revokes itself, and renews no more.
    const out = await cli("/v1/device/revoke", {
      device: id,
      at: now,
      signature: await laptop.sign(`stackforge-device-revoke\n${id}\n${now}`),
    });
    expect(out.body).toEqual({ ok: true });
    expect(
      (
        await cli("/v1/identity/renew", {
          device: id,
          at: now,
          signature: await laptop.sign(`stackforge-identity-renew\n${id}\n${now}`),
        })
      ).body,
    ).toEqual({ ok: false, reason: "revoked" });
    expect(await (await at("/developer/keys", { cookie })).text()).toContain("No device");
  });

  it("tells the device when the person denies it, and refuses a code nobody asked for", async () => {
    const cookie = await signUp("sam", "Sam");
    const box = await device();
    const { body } = await cli("/v1/device/code", { name: "CI box", publicKey: box.publicKey });
    const deviceCode = String(body.deviceCode);
    await form("/device/answer", { code: String(body.userCode), answer: "deny" }, cookie);
    const denied = await cli("/v1/device/token", {
      deviceCode,
      signature: await box.sign(`stackforge-device-token\n${deviceCode}`),
    });
    expect(denied.body).toEqual({ ok: false, reason: "access_denied" });
    expect(await (await form("/device", { code: "BCDFGHJK" }, cookie)).text()).toContain(
      "No device is waiting with this code.",
    );
    expect((await cli("/v1/device/code", { name: "x", publicKey: "short" })).status).toBe(400);
    // Signed out, the code page asks for the passkey first, then comes back.
    expect(await (await at("/device?code=ABCD")).text()).toContain("Create an account");
  });
});
