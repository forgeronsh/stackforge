/**
 * The Developer Program in workerd, end to end: a developer joins it and submits an app from the
 * CLI (its source by digest), Forgeron Cloud builds and seals it for every Organization, Forgeron
 * decides with a T-code (the operator's review calls), and the published version installs in
 * another Organization from the Marketplace.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { deployCloud, notesBundle } from "../test/deploy.ts";
import type { Workerd } from "./testing.ts";

let worker: Workerd;

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (bytes: Uint8Array | string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

beforeAll(async () => {
  worker = await deployCloud("moreau", { SF_OPERATOR_TOKEN: OPERATOR });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const ACCOUNT = "https://console.forgeron.test";
const OPERATOR = "operator-token-of-the-tests-0123456789abcdef";

/** One of the operator's review calls. */
const operator = async (path: string, body: unknown) =>
  (await (
    await at(`${ACCOUNT}/v1/operator/submissions/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  ).json()) as Record<string, unknown>;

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

const page = (path: string, body: unknown) =>
  at(`${ACCOUNT}${path}`, {
    method: "POST",
    headers: { origin: ACCOUNT, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** An account with a signed-in device, and the CLI's signed calls. */
async function developer(handle: string) {
  const options = (await (
    await page("/passkey/create/options", { handle, name: handle })
  ).json()) as { challenge: string; rpId: string };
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
  const plain = (path: string, body: unknown) =>
    at(`${ACCOUNT}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const started = (await (
    await plain("/v1/device/code", { name: "laptop", publicKey })
  ).json()) as {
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
    await plain("/v1/device/token", {
      deviceCode: started.deviceCode,
      signature: await sign(`stackforge-device-token\n${started.deviceCode}`),
    })
  ).json()) as { identity: { subject: { device: { id: string } } } };
  const device = issued.identity.subject.device.id;
  const call = async (method: string, path: string, body?: unknown) => {
    const raw =
      body === undefined
        ? new Uint8Array()
        : body instanceof Uint8Array
          ? (body as Uint8Array<ArrayBuffer>)
          : new TextEncoder().encode(JSON.stringify(body));
    const now = new Date().toISOString();
    const signature = await sign(
      `stackforge-call\n${method} ${new URL(path, ACCOUNT).pathname}\n${sha256(raw).slice(7)}\n${device}\n${now}`,
    );
    const reply = await at(`${ACCOUNT}${path}`, {
      method,
      headers: {
        "x-stackforge-device": device,
        "x-stackforge-at": now,
        "x-stackforge-signature": signature,
      },
      ...(method === "GET" ? {} : { body: raw }),
    });
    return {
      status: reply.status,
      body: (await reply.json()) as Record<string, unknown> & { error?: { code: string } },
    };
  };
  return { call };
}

type Dev = Awaited<ReturnType<typeof developer>>;

/** The source of the notes app at `version`, as `stackforge submit` lists it. */
async function source(version: string) {
  const files = new Map<string, Uint8Array>([
    ["app.ts", new TextEncoder().encode(`export default { version: "${version}" };\n`)],
    ["bun.lock", new TextEncoder().encode("{}\n")],
    ["bundle.sfb", await notesBundle(version)],
    ["package.json", new TextEncoder().encode('{"name":"notes"}\n')],
  ]);
  return {
    files,
    listed: [...files].map(([path, bytes]) => ({
      path,
      size: bytes.length,
      digest: sha256(bytes),
    })),
  };
}

/** `stackforge submit`, as the CLI drives it: open, upload, start, follow to the review. */
async function submit(dev: Dev, version: string) {
  const { files, listed } = await source(version);
  const opened = await dev.call("POST", "/v1/submissions", {
    app: "lea.notes",
    files: listed,
    note: "Notes for the whole team.",
  });
  expect(opened.status).toBe(201);
  const id = String(opened.body.id);
  const missing = opened.body.missing as string[];
  const sent: number[] = [];
  for (const [, bytes] of files)
    if (missing.includes(sha256(bytes)))
      sent.push((await dev.call("PUT", `/v1/blobs/${sha256(bytes)}`, bytes)).status);
  expect(sent).toEqual(missing.map(() => 200));
  let state = (await dev.call("POST", `/v1/submissions/${id}/start`, {})).body;
  for (let i = 0; i < 100 && state.state === "building"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    state = (await dev.call("GET", `/v1/submissions/${id}`)).body;
  }
  return { id, state };
}

const control = async (method: string, ...args: unknown[]) =>
  (
    await worker.fetch("/__test/control", {
      method: "POST",
      body: JSON.stringify({ method, args }),
    })
  ).json() as Promise<Record<string, unknown> & unknown[]>;

describe("the Developer Program", () => {
  it("joins, submits, is reviewed, is published, and installs from the Marketplace", async () => {
    const lea = await developer("lea");

    // Not a member yet: the CLI is told how to join.
    expect((await lea.call("GET", "/v1/developer")).body).toMatchObject({ joined: false });
    const early = await lea.call("POST", "/v1/submissions", {
      app: "lea.notes",
      files: (await source("1.0.0")).listed,
    });
    expect(early).toMatchObject({ status: 403, body: { error: { code: "SF6021" } } });

    expect((await lea.call("POST", "/v1/developer", { name: " " })).status).toBe(400);
    expect((await lea.call("POST", "/v1/developer", { name: "Léa Moreau" })).body).toMatchObject({
      joined: true,
      developer: { handle: "lea", name: "Léa Moreau" },
    });
    expect((await lea.call("GET", "/v1/developer")).body).toMatchObject({ joined: true });

    // Someone else's identifier, and the reserved one, are refused.
    for (const app of ["eve.notes", "forgeron.notes"]) {
      const refused = await lea.call("POST", "/v1/submissions", {
        app,
        files: (await source("1.0.0")).listed,
      });
      expect(refused).toMatchObject({ status: 403, body: { error: { code: "SF6022" } } });
    }

    const { id, state } = await submit(lea, "1.0.0");
    expect(state).toMatchObject({ state: "in-review", version: "1.0.0", publisher: "lea" });

    // One submission of an app at a time.
    const again = await lea.call("POST", "/v1/submissions", {
      app: "lea.notes",
      files: (await source("1.0.1")).listed,
    });
    expect(again).toMatchObject({ status: 403, body: { error: { code: "SF6023" } } });

    // What Forgeron's reviewers see waiting, with what the app asks for.
    const queue = await operator("list", {});
    expect(queue.waiting).toEqual([
      expect.objectContaining({ id, app: "lea.notes", note: "Notes for the whole team." }),
    ]);

    // A decision other than T-200 needs its reason; an unknown code is refused.
    expect(await operator("decide", { id, code: "T-401", reason: "" })).toMatchObject({
      ok: false,
      message: expect.stringContaining("Say why"),
    });
    expect(await operator("decide", { id, code: "T-999", reason: "x" })).toMatchObject({
      ok: false,
    });
    expect(await operator("decide", { id, code: "T-200", reason: "" })).toMatchObject({ ok: true });

    expect((await lea.call("GET", `/v1/submissions/${id}`)).body).toMatchObject({
      state: "published",
      decision: { code: "T-200", by: "forgeron-operator" },
    });

    // In the Marketplace, under its publisher, and installable in another Organization.
    expect(await control("listings")).toEqual([
      expect.objectContaining({ app_id: "lea.notes", version: "1.0.0", publisher: "lea" }),
    ]);
    const rita = await developer("rita");
    expect(
      (
        await rita.call("POST", "/v1/organizations/create", {
          handle: "atelier",
          name: "Atelier",
          adminEmail: "rita@atelier.test",
        })
      ).status,
    ).toBe(200);
    expect(await control("installListing", "atelier", "lea.notes", "per_rita")).toEqual({
      ok: true,
      version: "1.0.0",
    });

    // The same version cannot be submitted twice; a new one goes to the review again.
    const twice = await submit(lea, "1.0.0");
    expect(twice.state).toMatchObject({ state: "failed" });
    expect(String(twice.state.error)).toContain("SF6024");
    const next = await submit(lea, "1.1.0");
    expect(next.state).toMatchObject({ state: "in-review", version: "1.1.0" });
    expect(
      await operator("decide", { id: next.id, code: "T-403", reason: "The search finds nothing." }),
    ).toMatchObject({ ok: true });
    expect((await lea.call("GET", `/v1/submissions/${next.id}`)).body).toMatchObject({
      state: "changes-requested",
      decision: { code: "T-403", reason: "The search finds nothing." },
    });
    // The Marketplace keeps the published version.
    expect(await control("listings")).toEqual([
      expect.objectContaining({ app_id: "lea.notes", version: "1.0.0" }),
    ]);

    // A submission is withdrawn before its decision.
    const third = await submit(lea, "1.2.0");
    const withdrawn = await lea.call("POST", `/v1/submissions/${third.id}/withdraw`, {});
    expect(withdrawn.body).toMatchObject({ state: "withdrawn", decision: { code: "T-900" } });
    const list = (await lea.call("GET", "/v1/submissions")).body.submissions as { state: string }[];
    expect(list.map((s) => s.state)).toEqual([
      "withdrawn",
      "changes-requested",
      "failed",
      "published",
    ]);
  }, 60_000);
});
