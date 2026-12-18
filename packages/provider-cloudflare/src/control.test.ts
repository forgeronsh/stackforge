/**
 * The control plane in workerd: a developer's device creates an Organization through the API,
 * its hub and sign-in answer at once, its first admin is invited by mail; deleting it erases it
 * and its addresses answer 404.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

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
});
