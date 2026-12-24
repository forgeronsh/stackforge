/**
 * `stackforge deploy` against Forgeron Cloud in workerd (C7): a developer's device sends the
 * source by digest, Forgeron Cloud builds and seals it, the device seals it in turn, and the
 * Org Host installs it; a second deploy sends only what changed; a rollback goes back to the
 * version before; status says what is live.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create } from "../test/authenticator.ts";
import { deployCloud, notesBundle } from "../test/deploy.ts";
import type { Workerd } from "./testing.ts";
import { readZip } from "./zip.ts";

let worker: Workerd;

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (bytes: Uint8Array | string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

beforeAll(async () => {
  worker = await deployCloud("moreau");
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
  const signBytes = async (message: Uint8Array<ArrayBuffer>) =>
    new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message));
  const sign = async (message: string) =>
    toBase64Url(await signBytes(new TextEncoder().encode(message)));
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
  /** A call signed by the device, whatever its method. */
  const call = async (method: string, path: string, body?: unknown) => {
    const raw =
      body === undefined
        ? new Uint8Array()
        : body instanceof Uint8Array
          ? (body as Uint8Array<ArrayBuffer>)
          : new TextEncoder().encode(JSON.stringify(body));
    const now = new Date().toISOString();
    const digest = sha256(raw).slice("sha256:".length);
    const signature = await sign(
      `stackforge-call\n${method} ${new URL(path, ACCOUNT).pathname}\n${digest}\n${device}\n${now}`,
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
    const bytes = new Uint8Array(await reply.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // NDJSON stays text.
    }
    return { status: reply.status, body: parsed as Record<string, unknown> & unknown[], bytes };
  };
  return { call, device, signBytes };
}

/**
 * A project's source as `stackforge deploy` lists it. The builder of the tests builds a source
 * into its file `bundle.sfb`.
 */
async function source(version: string) {
  const files = new Map<string, Uint8Array>([
    ["app.ts", new TextEncoder().encode(`export default { version: "${version}" };\n`)],
    ["bun.lock", new TextEncoder().encode("{}\n")],
    ["bundle.sfb", await notesBundle(version)],
    ["package.json", new TextEncoder().encode('{"name":"notes"}\n')],
  ]);
  const listed = [...files].map(([path, bytes]) => ({
    path,
    size: bytes.length,
    digest: sha256(bytes),
  }));
  return { files, listed };
}

type Dev = Awaited<ReturnType<typeof developer>>;

/** `stackforge deploy`, as the CLI drives it: create, upload, start, follow, seal. */
async function deploy(dev: Dev, version: string, built?: string) {
  const { files, listed } = await source(version);
  const created = await dev.call("POST", "/v1/orgs/moreau/apps/lea.notes/deploys", {
    format: "stackforge.deploy-request/1",
    organization: "moreau",
    app: "lea.notes",
    from: {
      kind: "source",
      files: listed,
      lockfile: "bun.lock",
      distribution: "internal",
      ...(built === undefined ? {} : { built: { digest: built } }),
    },
    message: `notes ${version}`,
    cli: { version: "0.1.0" },
  });
  expect(created.status).toBe(201);
  const id = String(created.body.id);
  const missing = created.body.missing as string[];
  const sent: number[] = [];
  for (const [, bytes] of files)
    if (missing.includes(sha256(bytes)))
      sent.push((await dev.call("PUT", `/v1/blobs/${sha256(bytes)}`, bytes)).status);
  expect(sent).toEqual(missing.map(() => 200));
  const started = await dev.call("POST", `/v1/deploys/${id}/start`, {});
  expect(started.status).toBe(200);
  let deployState: Record<string, unknown> = started.body;
  for (let i = 0; i < 100 && deployState.state !== "waiting-seal"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    deployState = (await dev.call("GET", `/v1/deploys/${id}`)).body;
    if (deployState.state === "failed") throw new Error(JSON.stringify(deployState.error));
  }
  const needs = deployState.needs as { seal: { statement: string; bundle: string } };
  const payload = Buffer.from(needs.seal.statement, "base64");
  const type = "application/vnd.in-toto+json";
  const pae = Buffer.concat([
    Buffer.from(`DSSEv1 ${type.length} ${type} ${payload.length} `),
    payload,
  ]);
  const sig = toBase64(await dev.signBytes(pae));
  const sealed = await dev.call("POST", `/v1/deploys/${id}/seal`, {
    entry: {
      role: "publisher",
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: { publicKey: { hint: dev.device }, tlogEntries: [] },
      dsseEnvelope: {
        payload: needs.seal.statement,
        payloadType: type,
        signatures: [{ sig, keyid: dev.device }],
      },
    },
  });
  return { id, missing, sealed, bundle: needs.seal.bundle };
}

describe("stackforge deploy against Forgeron Cloud", () => {
  it("builds, seals twice, installs, and says where the app is", async () => {
    const lea = await developer("lea");
    await lea.call("POST", "/v1/organizations/create", {
      handle: "moreau",
      name: "Moreau Studio",
      adminEmail: "claire@moreau.test",
    });

    const first = await deploy(lea, "1.0.0");
    expect(first.missing).toHaveLength(4);
    expect(first.sealed).toMatchObject({
      status: 200,
      body: { state: "live", version: "1.0.0", kind: "deploy", organization: "moreau" },
    });
    const steps = first.sealed.body.steps as { name: string; state: string }[];
    expect(steps.map((s) => `${s.name}:${s.state}`)).toEqual([
      "upload:done",
      "install-deps:done",
      "analyze:done",
      "build:done",
      "seal:done",
      "check:done",
      "migrate:skipped",
      "install:done",
    ]);

    // The events say the same, in order, and resume after a seq.
    const events = (await lea.call("GET", `/v1/deploys/${first.id}/events?after=0`)).body;
    const lines = String(events)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { seq: number; type: string; state?: string });
    expect(lines.map((e) => e.seq)).toEqual(lines.map((_, i) => i + 1));
    expect(lines.filter((e) => e.type === "state").map((e) => e.state)).toEqual([
      "uploading",
      "queued",
      "building",
      "waiting-seal",
      "installing",
      "live",
    ]);
    expect(lines.some((e) => e.type === "log")).toBe(true);
    const later = (
      await lea.call("GET", `/v1/deploys/${first.id}/events?after=${lines.length - 1}`)
    ).body;
    expect(String(later).trim().split("\n")).toHaveLength(1);

    // A second deploy sends only what changed: the bundle and app.ts.
    const second = await deploy(lea, "1.1.0");
    expect(second.missing).toHaveLength(2);
    expect(second.sealed.body).toMatchObject({ state: "live", version: "1.1.0" });

    const status = await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes");
    // The owner of the Organization reads what the app logged, by its id or its address label.
    const filter = encodeURIComponent(JSON.stringify({ level: "warn", limit: 5 }));
    for (const app of ["lea.notes", "notes"]) {
      const base = `/v1/orgs/moreau/apps/${app}`;
      expect(await lea.call("GET", `${base}/logs?filter=${filter}`)).toMatchObject({
        status: 200,
        body: { runs: [], more: false },
      });
      expect((await lea.call("GET", `${base}/logs/none`)).body).toEqual({ detail: null });
      expect((await lea.call("GET", `${base}/metrics`)).body).toMatchObject({ step: "hour" });
      expect((await lea.call("GET", `${base}/errors`)).body).toEqual({ errors: [] });
    }
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/gone/logs")).status).toBe(404);
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/notes/logs/%zz")).status).toBe(400);
    const bad = encodeURIComponent('{"level":"loud"}');
    expect((await lea.call("GET", `/v1/orgs/moreau/apps/notes/logs?filter=${bad}`)).status).toBe(
      400,
    );
    expect(status.body).toMatchObject({
      app: "lea.notes",
      address: "https://notes-moreau.forgeron.test/",
      live: { version: "1.1.0" },
      kept: [{ version: "1.0.0" }],
      waiting: null,
    });

    // A version it keeps, as the .sfb it installed, both seals in it: what `verify` reads.
    const path = "/v1/orgs/moreau/apps/lea.notes/versions";
    const kept = await lea.call("GET", `${path}/1.0.0/bundle`);
    expect(kept.status).toBe(200);
    const unzipped = await readZip(kept.bytes);
    if (!unzipped.ok) throw new Error(JSON.stringify(unzipped));
    const envelope = JSON.parse(new TextDecoder().decode(unzipped.files.get("signature.json"))) as {
      signatures: { role: string }[];
    };
    expect(envelope.signatures.map((s) => s.role)).toEqual(["publisher", "build"]);
    expect(await lea.call("GET", `${path}/0.9.0/bundle`)).toMatchObject({
      status: 404,
      body: { error: { code: "SF7001" } },
    });
    const eve = await developer("mallory");
    expect((await eve.call("GET", `${path}/1.0.0/bundle`)).status).toBe(403);
    // What the seals are checked against is public.
    const root = await at(`${ACCOUNT}/v1/trust-root`);
    expect(root.status).toBe(200);
    expect(await root.json()).toMatchObject({ format: "stackforge.trust-root/1" });

    // Back to 1.0.0: no migration in between, so no data to restore.
    const back = await lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/rollbacks", {
      to: "1.0.0",
      restore: "none",
    });
    expect(back).toMatchObject({
      status: 201,
      body: { kind: "rollback", state: "live", version: "1.0.0" },
    });
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes")).body).toMatchObject({
      live: { version: "1.0.0" },
    });
    const gone = await lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/rollbacks", {
      to: "0.9.0",
      restore: "none",
    });
    expect(gone).toMatchObject({
      status: 409,
      body: { state: "failed", error: { code: "SF7009" } },
    });

    // Builds is optional: the developer built 1.2.0 themselves and says which bundle they got.
    // Forgeron Cloud rebuilds the same source and refuses a digest that is not the rebuild's.
    const refused = await deploy(lea, "1.2.0", "sha256:" + "0".repeat(64)).catch((e: unknown) =>
      String(e),
    );
    expect(refused).toContain("SF7012");
    // The refusal names the rebuild's digest: with that one, the same source goes live.
    const rebuild = /gives (sha256:[0-9a-f]{64})/.exec(refused as string)?.[1] ?? "";
    expect(rebuild).not.toBe("");
    const checked = await deploy(lea, "1.2.0", rebuild);
    expect(checked.sealed.body).toMatchObject({ state: "live", version: "1.2.0" });
  });

  it("refuses another's Organization, a seal of another key, and files that lie", async () => {
    const eve = await developer("eve");
    const theirs = await eve.call("POST", "/v1/orgs/moreau/apps/eve.notes/deploys", {});
    expect(theirs).toMatchObject({ status: 403, body: { error: { code: "SF7002" } } });
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes/logs")).status).toBe(403);

    const bytes = new TextEncoder().encode("hello");
    const lie = await eve.call("PUT", `/v1/blobs/${sha256("other")}`, bytes);
    expect(lie).toMatchObject({ status: 400, body: { error: { code: "SF7001" } } });

    const unsigned = await at(`${ACCOUNT}/v1/deploys/dep_01JF0000000000000000000000`);
    expect(unsigned.status).toBe(401);

    // An app of eve in her own Organization, sealed with a key that is not her device's.
    await eve.call("POST", "/v1/organizations/create", {
      handle: "evecorp",
      name: "Eve Corp",
      adminEmail: "eve@evecorp.test",
    });
    const { listed } = await source("9.9.9");
    const created = await eve.call("POST", "/v1/orgs/evecorp/apps/eve.notes/deploys", {
      format: "stackforge.deploy-request/1",
      organization: "evecorp",
      app: "eve.notes",
      from: { kind: "source", files: listed, lockfile: "bun.lock", distribution: "internal" },
      cli: { version: "0.1.0" },
    });
    expect(created.status).toBe(201);
    const id = String(created.body.id);
    const early = await eve.call("POST", `/v1/deploys/${id}/start`, {});
    expect(early).toMatchObject({
      status: 409,
      body: { error: { code: "SF7003", retryable: true } },
    });
    const forged = await eve.call("POST", `/v1/deploys/${id}/seal`, {
      entry: {
        role: "publisher",
        mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
        verificationMaterial: { publicKey: { hint: eve.device }, tlogEntries: [] },
        dsseEnvelope: {
          payload: "e30=",
          payloadType: "application/vnd.in-toto+json",
          signatures: [{ sig: toBase64(new Uint8Array(64)) }],
        },
      },
    });
    expect(forged).toMatchObject({ status: 400, body: { error: { code: "SF6003" } } });
    // Another account does not see the deploy.
    const lea = await developer("lea2");
    expect((await lea.call("GET", `/v1/deploys/${id}`)).status).toBe(404);
    expect((await eve.call("POST", `/v1/deploys/${id}/cancel`, {})).body).toMatchObject({
      state: "cancelled",
    });
  });
});
