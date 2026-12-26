/**
 * `stackforge deploy` against Forgeron Cloud in workerd (C7): a developer's device sends the
 * source by digest, Forgeron Cloud builds and seals it, the device seals it in turn, and the
 * Org Host installs it; a second deploy sends only what changed; a rollback goes back to the
 * version before; status says what is live.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create, get, type SoftPasskey } from "../test/authenticator.ts";
import { deployCloud, notesBundle, publisherSeal } from "../test/deploy.ts";
import { sealedBundle } from "../test/sealed.ts";
import type { Workerd } from "./testing.ts";
import { readZip } from "./zip.ts";

let worker: Workerd;

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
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
/** A developer: the calls of their CLI, and what their device signs. */
interface Dev {
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> & unknown[] }>;
  device: string;
  signBytes(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
  cookie: string;
  passkey: SoftPasskey;
}
/** The developers of these tests, by handle. */
const devs = new Map<string, Dev>();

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
  const dev = { call, device, signBytes, cookie, passkey: made.passkey };
  devs.set(handle, dev);
  return dev;
}

/** One method of the Organization's own object. */
const org = async (method: string, ...args: unknown[]) =>
  (await (
    await worker.fetch("/__test/org?org=moreau", {
      method: "POST",
      body: JSON.stringify({ method, args }),
    })
  ).json()) as { result: unknown };

/**
 * A project's source as `stackforge deploy` lists it. The builder of the tests builds a source
 * into its file `bundle.sfb`.
 */
async function source(version: string, app?: string) {
  const files = new Map<string, Uint8Array>([
    ["app.ts", new TextEncoder().encode(`export default { version: "${version}" };\n`)],
    ["bun.lock", new TextEncoder().encode("{}\n")],
    ["bundle.sfb", await notesBundle(version, app)],
    ["package.json", new TextEncoder().encode('{"name":"notes"}\n')],
  ]);
  const listed = [...files].map(([path, bytes]) => ({
    path,
    size: bytes.length,
    digest: sha256(bytes),
  }));
  return { files, listed };
}

/** `stackforge deploy`, as the CLI drives it: create, upload, start, follow, seal. */
async function deploy(dev: Dev, version: string, built?: string, app = "lea.notes", to = "moreau") {
  const { files, listed } = await source(version, app);
  const created = await dev.call("POST", `/v1/orgs/${to}/apps/${app}/deploys`, {
    format: "stackforge.deploy-request/1",
    organization: "moreau",
    app,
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
  const sealed = await dev.call(
    "POST",
    `/v1/deploys/${id}/seal`,
    await publisherSeal(dev, needs.seal.statement),
  );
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
    // The Organization's AI: its owner gives a key, which nobody reads again.
    const ai = "/v1/orgs/moreau/ai";
    const given = await lea.call("POST", ai, {
      enabled: true,
      sources: [{ id: "claude", api: "anthropic", key: "k-fake" }],
      models: [{ name: "fast", source: "claude", model: "claude-haiku-5-5" }],
    });
    expect(given).toMatchObject({
      status: 200,
      body: { settings: { sources: [{ id: "claude", key_set: true }] }, usage: { by_app: [] } },
    });
    expect(JSON.stringify(given.body)).not.toContain("k-fake");
    const lost = { models: [{ name: "fast", source: "gone", model: "x" }] };
    expect((await lea.call("POST", ai, lost)).status).toBe(409);
    const wrong = await lea.call("POST", ai, { sources: [{ id: "A b", api: "x", key: "k-fake" }] });
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).not.toContain("k-fake");
    expect((await lea.call("GET", `${ai}?month=x`)).status).toBe(400);
    // A program of theirs gets a key, told once, for what the app lets it do.
    const machines = "/v1/orgs/moreau/machines";
    const create = { do: "create", name: "nightly", access: { notes: ["read"] } };
    const made = await lea.call("POST", machines, create);
    expect(made).toMatchObject({
      status: 200,
      body: { key: { key: expect.stringMatching(/^sfk_/) }, machines: [{ access: create.access }] },
    });
    expect(await lea.call("POST", machines, create)).toMatchObject({ status: 409 });
    expect(await lea.call("POST", machines, { do: "fly" })).toMatchObject({ status: 400 });
    const listed = await lea.call("GET", machines);
    expect(listed.body).toMatchObject({ machines: [{ name: "nightly", keys: [{ used: null }] }] });
    expect(JSON.stringify(listed.body)).not.toContain((made.body.key as { key: string }).key);
    // Its settings and flags: this app declares none.
    const settings = "/v1/orgs/moreau/settings";
    expect(await lea.call("GET", `${settings}?app=notes`)).toMatchObject({
      status: 200,
      body: { settings: [], flags: [] },
    });
    expect((await lea.call("GET", `${settings}?app=gone`)).status).toBe(404);
    const change = { do: "set", name: "a.b", to: "everyone", value: 1 };
    expect(await lea.call("POST", settings, { app: "notes", change })).toMatchObject({
      status: 409,
      body: { error: { message: "notes declares no setting or flag a.b." } },
    });
    expect((await lea.call("POST", settings, { app: "notes", change: {} })).status).toBe(400);
    // What it may use: the owner sets less than the platform gives, never more.
    const quotas = "/v1/orgs/moreau/apps/notes/quotas";
    const limitOf = async (reply: Promise<{ body: unknown }>) =>
      ((await reply).body as { quotas: { name: string; limit: number }[] }).quotas.find(
        (q) => q.name === "http_calls",
      )?.limit;
    expect(await limitOf(lea.call("GET", quotas))).toBe(20_000);
    const set = (limit: number | null) => lea.call("POST", quotas, { name: "http_calls", limit });
    expect(await limitOf(set(10))).toBe(10);
    expect((await set(20_001)).status).toBe(409);
    expect((await set(-1)).status).toBe(400);
    expect(await limitOf(set(null))).toBe(20_000);
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/gone/quotas")).status).toBe(404);

    // Which sites may show its pages in a frame.
    const embeds = "/v1/orgs/moreau/apps/notes/embeds";
    expect(await lea.call("GET", embeds)).toMatchObject({ status: 200, body: { sites: [] } });
    const sites = ["https://www.example.com"];
    expect(await lea.call("POST", embeds, { sites })).toMatchObject({ body: { sites } });
    expect(await lea.call("GET", embeds)).toMatchObject({ body: { sites } });
    expect((await lea.call("POST", embeds, { sites: ["*"] })).status).toBe(400);
    expect((await lea.call("POST", embeds, { sites: [] })).body).toMatchObject({ sites: [] });

    // What a removal takes away, and what it refuses.
    const removal = "/v1/orgs/moreau/apps/lea.notes/removal";
    expect(await lea.call("GET", removal)).toMatchObject({
      status: 200,
      body: { app: "lea.notes", database: expect.any(Number), usedBy: [], removed: null },
    });
    for (const [method, path, body, status] of [
      ["POST", removal, { days: -1 }, 400],
      ["POST", removal, { days: 1.5 }, 400],
      ["DELETE", removal, undefined, 404],
      ["GET", removal.replace("lea.notes", "lea.gone"), undefined, 404],
    ] as const)
      expect((await lea.call(method, path, body)).status).toBe(status);
    expect((await lea.call("GET", "/v1/orgs/moreau/removed")).body).toMatchObject({ apps: [] });
    // How long its tables keep their rows: `notes` has no table that says so.
    const retention = "/v1/orgs/moreau/apps/notes/retention";
    expect(await lea.call("GET", retention)).toMatchObject({ status: 200, body: { tables: [] } });
    for (const [given, status] of [
      [{ table: "notes", days: 0 }, 400],
      [{ table: "notes" }, 400],
      [{ table: "notes", days: null }, 409],
    ] as const)
      expect((await lea.call("POST", retention, given)).status).toBe(status);
    expect((await lea.call("GET", retention.replace("notes/", "gone/"))).status).toBe(404);
    // What is held of a person, and their erasure.
    await org("addPerson", { name: "Max", email: "max@moreau.fr" });
    const max = "/v1/orgs/moreau/people/max%40moreau.fr";
    const person = { email: "max@moreau.fr" };
    expect(await lea.call("GET", max)).toMatchObject({ status: 200, body: { person } });
    expect((await lea.call("GET", `${max}?copy=1`)).body).toMatchObject({ person });
    expect((await lea.call("POST", max, { force: "yes" })).status).toBe(400);
    expect((await lea.call("POST", max, { force: true })).body).toMatchObject({ erased: true });
    expect((await lea.call("GET", max)).status).toBe(404);
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/notes/logs/%zz")).status).toBe(400);
    // Its mails, and the addresses no app writes to any more.
    const mails = await lea.call("GET", "/v1/orgs/moreau/apps/notes/mails?limit=5");
    expect(mails).toMatchObject({ status: 200, body: { mails: [] } });
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/gone/mails")).status).toBe(404);
    // Through the Organization's own mail server, for one of them.
    const way = "/v1/orgs/moreau/apps/notes/mail-sender";
    expect((await lea.call("GET", way)).body).toEqual({ sender: null });
    const server = { email: "help@moreau.test", host: "smtp.moreau.test", port: 587, user: "help" };
    for (const wrong of [{ port: 25 }, { host: "10.0.0.1" }, { host: "localhost" }, { email: "x" }])
      expect(await lea.call("POST", way, { ...server, password: "p", ...wrong })).toMatchObject({
        status: 400,
      });
    expect((await lea.call("POST", way, server)).status).toBe(400);
    expect((await lea.call("POST", way, { ...server, password: "p" })).body).toEqual({
      sender: server,
    });
    expect((await lea.call("GET", way)).body).toEqual({ sender: server });
    expect((await lea.call("DELETE", way)).body).toEqual({ sender: null });
    expect((await lea.call("POST", `${way.replace("sender", "tests")}`, { to: "x" })).status).toBe(
      400,
    );
    // A domain of its own is taken only where the platform has a zone for them.
    const domains = "/v1/orgs/moreau/domains";
    expect((await lea.call("GET", domains)).body).toEqual({ domains: [] });
    const own = { app: "notes", host: "support.moreau.test" };
    expect(await lea.call("POST", domains, own)).toMatchObject({
      status: 400,
      body: { error: { message: expect.stringContaining("does not take domains") } },
    });
    expect((await lea.call("POST", domains, { app: "notes" })).status).toBe(400);
    for (const [method, path] of [
      ["DELETE", ""],
      ["POST", "/check"],
      ["POST", "/primary"],
    ] as const)
      expect((await lea.call(method, `${domains}/${own.host}${path}`)).status).toBe(404);
    const dead = { email: "gone@example.com", why: "bounced", reason: "550", app: "lea.notes" };
    await org("blockMail", dead);
    const blocked = "/v1/orgs/moreau/blocked-mail";
    expect((await lea.call("GET", `${blocked}?search=GONE`)).body).toEqual({
      addresses: [{ ...dead, at: expect.stringMatching(/Z$/) }],
    });
    const unblock = `${blocked}/${encodeURIComponent("Gone@example.com")}`;
    expect((await lea.call("DELETE", unblock)).body).toEqual({ unblocked: true });
    expect((await lea.call("DELETE", unblock)).body).toEqual({ unblocked: false });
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
  }, 30_000);

  it("refuses another's Organization, a seal of another key, and files that lie", async () => {
    const eve = await developer("eve");
    const theirs = await eve.call("POST", "/v1/orgs/moreau/apps/eve.notes/deploys", {});
    expect(theirs).toMatchObject({ status: 403, body: { error: { code: "SF7002" } } });
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes/logs")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes/quotas")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/apps/lea.notes/embeds")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/ai")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/machines")).status).toBe(403);
    expect((await eve.call("GET", "/v1/orgs/moreau/settings?app=notes")).status).toBe(403);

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

  it("takes the versions of the developers an Organization vouches for, until they leave", async () => {
    const lea = devs.get("lea")!;
    const sam = await developer("sam");
    const refused = { status: 403, body: { error: { code: "SF7002" } } };
    const theirs = "/v1/orgs/moreau/apps/sam.ideas";
    expect(await sam.call("POST", `${theirs}/deploys`, {})).toMatchObject(refused);
    expect(await sam.call("POST", "/v1/orgs/moreau/developers", { handle: "sam" })).toMatchObject(
      refused,
    );
    const vouched = await lea.call("POST", "/v1/orgs/moreau/developers", { handle: "@sam" });
    expect(vouched.status).toBe(201);

    // Their own app, then one in the name of the Organization: their certificate lists it.
    for (const app of ["sam.ideas", "moreau.board"]) {
      const { sealed } = await deploy(sam, "1.0.0", undefined, app);
      expect(sealed.body).toMatchObject({ app, state: "live", version: "1.0.0" });
    }
    // They read what their own app logs; the others' logs are the owner's to read.
    expect((await sam.call("GET", `${theirs}/logs`)).status).toBe(200);
    expect((await sam.call("GET", `${theirs}/quotas`)).status).toBe(200);
    expect((await sam.call("GET", `${theirs}/mails`)).status).toBe(200);
    expect(await sam.call("GET", `${theirs}/mail-sender`)).toMatchObject({ status: 403 });
    expect(await sam.call("GET", "/v1/orgs/moreau/apps/notes/mails")).toMatchObject(refused);
    expect(await sam.call("GET", "/v1/orgs/moreau/blocked-mail")).toMatchObject({ status: 403 });
    expect(await sam.call("GET", "/v1/orgs/moreau/domains")).toMatchObject({ status: 403 });
    const more = { name: "http_calls", limit: null };
    expect(await sam.call("POST", `${theirs}/quotas`, more)).toMatchObject({ status: 403 });
    for (const app of ["lea.notes", "notes", "moreau.board"])
      expect(await sam.call("GET", `/v1/orgs/moreau/apps/${app}/logs`)).toMatchObject(refused);
    // The address of another app is not theirs to take.
    expect((await deploy(sam, "1.0.0", undefined, "sam.notes")).sealed.body).toMatchObject({
      state: "failed",
      error: { code: "SF7009", message: expect.stringContaining("lea.notes") },
    });
    const { result: state } = await org("installState", "moreau.board");
    expect(state).toMatchObject({ current: { publisher: { handle: "sam" } } });

    const left = await lea.call("DELETE", "/v1/orgs/moreau/developers/sam");
    expect(left).toMatchObject({ status: 200, body: { handle: "sam", revoked: true } });
    expect(await sam.call("POST", `${theirs}/deploys`, {})).toMatchObject(refused);
    // What they sealed keeps running.
    expect((await org("installState", "moreau.board")).result).toMatchObject({
      current: { version: "1.0.0" },
    });
  });

  it("tells the admins of a revocation, once, and lets them check for themselves", async () => {
    const lea = devs.get("lea")!;
    const live = async () =>
      (await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes")).body.live as { version: string };
    const { version } = await live();
    const { result } = await org("installState", "lea.notes");
    const { digest } = (result as { current: { digest: string } }).current;
    const admin = String((await org("addPerson", { email: "claire@moreau.test" })).result);
    await org("addToTeam", admin, "admin");
    await worker.fetch("/__test/mail");
    const check = async () =>
      (await org("admin", "admin.trust.check", {}, admin, "admin")).result as {
        ok: boolean;
        value: { sequence: number; stale: boolean; versions: Record<string, unknown>[] };
      };
    const before = await check();
    expect(before).toMatchObject({ ok: true, value: { stale: false } });
    expect(before.value.versions.filter((v) => v.revoked !== null)).toEqual([]);

    const revoke = (entry: unknown) =>
      at(`${ACCOUNT}/v1/operator/revocations/add`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
        body: JSON.stringify(entry),
      }).then((r) => r.json());
    expect(
      await revoke({ kind: "bundle", subject: digest, reason: "vulnerability" }),
    ).toMatchObject({ ok: true, waiting: [] });

    const mails = async () =>
      ((await (await worker.fetch("/__test/mail")).json()) as { to: string; text: string }[]).map(
        ({ to, text }) => ({ to, text: JSON.parse(text) as unknown }),
      );
    expect(await mails()).toEqual([
      {
        to: "claire@moreau.test",
        text: [{ app: "lea.notes", version, reason: "vulnerability" }],
      },
    ]);
    // Something else revoked later does not write to them again.
    await revoke({ kind: "bundle", subject: `sha256:${"9".repeat(64)}`, reason: "malware" });
    expect(await mails()).toEqual([]);

    // Still in service, flagged; and anybody reads the signed list.
    expect(await live()).toMatchObject({ version });
    const after = await check();
    expect(after.value.sequence).toBe(before.value.sequence + 2);
    expect(after.value.versions.filter((v) => v.revoked !== null)).toEqual([
      expect.objectContaining({
        app: "lea.notes",
        version,
        state: "live",
        revoked: expect.objectContaining({ kind: "bundle", reason: "vulnerability" }),
      }),
    ]);
    const list = (await (await at(`${ACCOUNT}/v1/revocations`)).json()) as { payload: string };
    expect(JSON.parse(Buffer.from(list.payload, "base64").toString())).toMatchObject({
      format: "stackforge.revocations/1",
      sequence: after.value.sequence,
    });

    // Another version replaces it, and the revoked one does not come back.
    const next = await deploy(lea, "1.3.0");
    expect(next.sealed.body).toMatchObject({ state: "live", version: "1.3.0" });
    expect(
      await lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/rollbacks", {
        to: version,
        restore: "none",
      }),
    ).toMatchObject({ status: 409, body: { state: "failed", error: { code: "SF6005" } } });
  });

  it("pauses a dangerous version until another one is live, or its order is lifted", async () => {
    const lea = devs.get("lea")!;
    const operator = async (path: string, body: unknown) =>
      (
        await at(`${ACCOUNT}/v1/operator/${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json() as Promise<Record<string, unknown>>;
    const pause = (body?: unknown) =>
      lea.call(body === undefined ? "GET" : "POST", "/v1/orgs/moreau/apps/lea.notes/pause", body);
    const { result } = await org("installState", "lea.notes");
    const { digest, version } = (result as { current: { digest: string; version: string } })
      .current;
    // A member signed in to the app.
    const sam = String((await org("addPerson", { email: "sam@moreau.test" })).result);
    await org("addToTeam", sam, "admin");
    const { token } = (await org("startSession", sam, "passkey")).result as { token: string };
    const app = "https://notes-moreau.forgeron.test";
    const handed = await at("https://moreau.forgeron.test/?app=notes&return=/", {
      cookie: `__Host-sf_org=${token}`,
    });
    const traded = await at(handed.headers.get("location") ?? "");
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const open = (accept = "text/html") => at(`${app}/`, { cookie, headers: { accept } });
    expect((await open()).status).not.toBe(503);

    const order = {
      app: "lea.notes",
      versions: [{ version, digest }],
      reason: "vulnerability",
      message: "Anyone can read the notes.",
    };
    // The operator first hears who it stops, and signs with that count.
    const counted = { ok: true, signed: false, running: ["moreau"] };
    expect(await operator("stops/add", order)).toEqual(counted);
    expect(await operator("stops/add", { ...order, confirm: 3 })).toMatchObject({
      ok: false,
      reason: "count_changed",
    });
    expect(await operator("stops/add", { ...order, reason: "policy", confirm: 1 })).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect((await open()).status).not.toBe(503);
    await worker.fetch("/__test/mail");
    const signed = await operator("stops/add", { ...order, confirm: 1 });
    expect(signed).toMatchObject({ ok: true, signed: true, waiting: [] });

    const page = await open();
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("Anyone can read the notes.");
    const call = await open("application/json");
    expect([call.status, call.headers.get("retry-after")]).toEqual([503, "3600"]);
    // Without a session, a caller learns only that it is paused.
    const hook = await at(`${app}/_sf/hooks/x`, { method: "POST", body: "{}" });
    expect(hook.status).toBe(503);
    expect(await hook.text()).not.toContain("notes.");
    expect(
      ((await (await worker.fetch("/__test/mail")).json()) as { text: string }[]).map(
        (m) => JSON.parse(m.text) as unknown,
      ),
    ).toContainEqual([{ app: "lea.notes", version, reason: "vulnerability", paused: true }]);
    expect((await pause()).body).toMatchObject({
      paused: { by: "forgeron", reason: "vulnerability", order: signed.order },
      resumedUntil: null,
    });

    // Its owner may run it 72 hours more, and says why.
    expect(await pause({ paused: false })).toMatchObject({ status: 409 });
    const resumed = await pause({ paused: false, message: "Closing the month." });
    expect(resumed).toMatchObject({ status: 200, body: { paused: null } });
    const left = Date.parse(String(resumed.body.resumedUntil)) - Date.now();
    expect(Math.round(left / 3_600_000)).toBe(72);
    expect((await open()).status).not.toBe(503);

    // Their own pause is theirs to end; Forgeron's order still holds behind it.
    await pause({ paused: true, message: "Moving off it." });
    expect((await open()).status).toBe(503);
    await pause({ paused: false, message: "Again." });

    // For malware nobody but another version ends it.
    const harmful = await operator("stops/add", { ...order, reason: "malware", confirm: 1 });
    expect(await pause({ paused: false, message: "Please." })).toMatchObject({ status: 409 });
    expect((await open()).status).toBe(503);
    expect(await operator("stops/lift", { order: "stop_01JF0000000000000000000000" })).toEqual({
      ok: false,
      reason: "unknown_order",
    });
    expect((await deploy(lea, "1.4.0")).sealed.body).toMatchObject({ state: "live" });
    expect((await open()).status).not.toBe(503);
    const back = () =>
      lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/rollbacks", {
        to: version,
        restore: "none",
      });
    expect(await back()).toMatchObject({ status: 409, body: { error: { code: "SF6005" } } });
    // Nor does a workflow it started go on with it.
    const gone = async () => (await org("goneVersion", "lea.notes", digest)).result;
    expect(await gone()).toContain("revoked");

    // Lifted, both orders let it come back.
    for (const { order: id } of [signed, harmful])
      expect(await operator("stops/lift", { order: id })).toMatchObject({ ok: true, waiting: [] });
    expect(await gone()).toBeNull();
    expect(await back()).toMatchObject({ status: 201, body: { state: "live" } });
    expect((await open()).status).not.toBe(503);
    await deploy(lea, "1.4.1");

    const { result: history } = await org("installHistory", "lea.notes");
    expect(history).toContainEqual(
      expect.objectContaining({ action: "resumed", reason: "Closing the month." }),
    );
  });

  it("takes a bundle built on the workstation as a development version only", async () => {
    const lea = devs.get("lea")!;
    const send = async (distribution: string, bundle: Uint8Array) => {
      const digest = sha256(bundle);
      const created = await lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/deploys", {
        format: "stackforge.deploy-request/1",
        organization: "moreau",
        app: "lea.notes",
        from: { kind: "bundle", bundle: { digest, size: bundle.length }, distribution },
        cli: { version: "0.1.0" },
      });
      if (created.status !== 201) return created;
      await lea.call("PUT", `/v1/blobs/${digest}`, bundle);
      return lea.call("POST", `/v1/deploys/${String(created.body.id)}/start`, {});
    };
    const bundle = await notesBundle("1.5.0-dev.1");
    await lea.call("POST", "/v1/orgs/moreau/developer-mode", { enabled: false });
    expect(await send("development", bundle)).toMatchObject({
      status: 409,
      body: { error: { code: "SF7009" } },
    });
    await lea.call("POST", "/v1/orgs/moreau/developer-mode", { enabled: true });
    // Nobody checked it: it cannot pass for a version of the Organization.
    expect(await send("internal", bundle)).toMatchObject({
      status: 400,
      body: { error: { code: "SF7001" } },
    });
    // Another app's bundle, or something that is no bundle.
    for (const wrong of [await notesBundle("1.5.0-dev.1", "lea.crm"), new Uint8Array([1, 2, 3])])
      expect((await send("development", wrong)).body).toMatchObject({
        state: "failed",
        error: { code: "SF7001" },
      });

    const waiting = await send("development", bundle);
    expect(waiting.body).toMatchObject({
      state: "waiting-seal",
      version: "1.5.0-dev.1",
      distribution: "development",
    });
    const { seal } = waiting.body.needs as { seal: { statement: string } };
    const said = JSON.parse(Buffer.from(seal.statement, "base64").toString());
    expect(said.predicate).toMatchObject({
      distribution: "development",
      signedFor: "moreau",
      signer: { via: "workstation" },
    });
    // Forgeron does not seal it, so it does not date it either.
    expect(said.predicate).not.toHaveProperty("builtAt");
    const live = await lea.call(
      "POST",
      `/v1/deploys/${String(waiting.body.id)}/seal`,
      await publisherSeal(lea, seal.statement),
    );
    expect(live.body).toMatchObject({ state: "live", version: "1.5.0-dev.1" });
  });

  it("keeps its own instance id, and an isolated instance takes only what Forgeron built", async () => {
    const lea = devs.get("lea")!;
    const { result: instance } = await org("instance");
    expect(instance).toMatch(/^inst_[0-9A-HJKMNP-TV-Z]{26}$/);
    await org("setIsolation", { on: true, allow: ["feature.ai", "feature.ai"] });
    expect((await org("isolation")).result).toEqual({ on: true, allow: ["feature.ai"] });
    expect((await deploy(lea, "1.6.0")).sealed.body).toMatchObject({ state: "live" });
    await org("setIsolation", { on: false, allow: [] });
    expect((await org("isolation")).result).toEqual({ on: false, allow: [] });
    expect((await org("instance")).result).toBe(instance);
  });

  it("opens another instance of an Organization, where a version is tried then promoted", async () => {
    const lea = devs.get("lea")!;
    const sam = devs.get("sam")!;
    const instances = "/v1/orgs/moreau/instances";
    const lyon = { name: "lyon", title: "Agence de Lyon", adminEmail: "lyon@moreau.test" };
    const main = {
      name: "main",
      title: "Moreau Studio",
      address: "moreau",
      url: "https://moreau.forgeron.test/",
    };
    expect((await lea.call("GET", instances)).body).toEqual({
      organization: "moreau",
      instances: [main],
    });
    expect((await sam.call("POST", instances, lyon)).status).toBe(403);
    for (const wrong of [{ name: "main" }, { name: "ly-on" }, { title: "" }, { adminEmail: "x" }])
      expect((await lea.call("POST", instances, { ...lyon, ...wrong })).status).toBe(400);
    expect((await lea.call("GET", "/v1/orgs/moreau--lyon/apps/lea.notes")).status).toBe(404);

    await worker.fetch("/__test/mail");
    const opened = await lea.call("POST", instances, lyon);
    expect(opened).toMatchObject({
      status: 201,
      body: { address: "moreau--lyon", url: "https://moreau--lyon.forgeron.test/" },
    });
    expect((await lea.call("POST", instances, lyon)).status).toBe(400);
    const [mail] = (await (await worker.fetch("/__test/mail")).json()) as Record<string, string>[];
    expect(mail).toMatchObject({ to: "lyon@moreau.test" });
    expect(mail?.text).toContain("https://moreau--lyon.forgeron.test/invite?token=");
    expect((await lea.call("GET", instances)).body.instances).toMatchObject([
      main,
      { name: "lyon", address: "moreau--lyon" },
    ]);
    const home = await at("https://moreau--lyon.forgeron.test/", {
      headers: { accept: "text/html" },
    });
    expect(home.status).toBe(200);
    expect((await at("https://moreau--paris.forgeron.test/")).status).toBe(404);

    // Deployed there only, at its address, with the seals of the Organization.
    const before = (await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes")).body.live;
    const tried = await deploy(lea, "2.0.0", undefined, "lea.notes", "moreau--lyon");
    expect(tried.sealed.body).toMatchObject({ state: "live", organization: "moreau" });
    expect((await lea.call("GET", "/v1/orgs/moreau--lyon/apps/lea.notes")).body).toMatchObject({
      address: "https://notes-moreau--lyon.forgeron.test/",
      live: { version: "2.0.0", digest: tried.bundle },
      kept: [],
    });
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes")).body.live).toEqual(before);
    expect((await at("https://notes-moreau--lyon.forgeron.test/api/x")).status).toBe(401);

    // The same sealed version in the main instance, without a build.
    const promote = (from: string) =>
      lea.call("POST", "/v1/orgs/moreau/apps/lea.notes/promotions", { from });
    for (const from of ["moreau", "moreau--paris", "evecorp"])
      expect((await promote(from)).status).toBe(400);
    const promoted = await promote("moreau--lyon");
    expect(promoted).toMatchObject({
      status: 201,
      body: { state: "live", version: "2.0.0", bundle: { digest: tried.bundle } },
    });
    expect((await lea.call("GET", "/v1/orgs/moreau/apps/lea.notes")).body.live).toMatchObject({
      version: "2.0.0",
      digest: tried.bundle,
    });
    // A promoted version is kept with its seals, as one deployed there.
    const kept = "/v1/orgs/moreau/apps/lea.notes/versions/2.0.0/bundle";
    expect((await lea.call("GET", kept)).status).toBe(200);

    // Its settings and its backups are its own.
    const mode = "/v1/orgs/moreau--lyon/developer-mode";
    expect((await lea.call("GET", mode)).body).toMatchObject({ enabled: false });
    const saved = await lea.call("POST", "/v1/organizations/backup", { handle: "moreau--lyon" });
    expect(String(saved.body.key)).toMatch(/^inst_/);
    expect(
      (await lea.call("POST", "/v1/organizations/backups", { handle: "moreau--paris" })).body,
    ).toEqual({ ok: false, reason: "unknown_organization" });

    // Deleted, it takes nothing of the main one along.
    expect((await sam.call("DELETE", `${instances}/lyon`)).status).toBe(403);
    expect((await lea.call("DELETE", `${instances}/main`)).status).toBe(404);
    expect((await lea.call("DELETE", `${instances}/lyon`)).status).toBe(200);
    expect((await lea.call("GET", instances)).body.instances).toEqual([main]);
    expect((await lea.call("GET", kept)).status).toBe(200);
    // An Organization goes with its instances.
    const eve = devs.get("eve")!;
    await eve.call("POST", "/v1/orgs/evecorp/instances", { ...lyon, name: "test" });
    await eve.call("POST", "/v1/organizations/delete", { handle: "evecorp" });
    await eve.call("POST", "/v1/organizations/create", {
      handle: "evecorp",
      name: "Eve Corp",
      adminEmail: "eve@evecorp.test",
    });
    expect((await eve.call("GET", "/v1/orgs/evecorp/instances")).body.instances).toHaveLength(1);
  });

  it("opens the protected fields of an app once the passkey of its owner signs the terms", async () => {
    const [lea, sam] = [devs.get("lea")!, devs.get("sam")!];
    const asks = {
      ...{ domain: "lea.payroll", mode: "write", fields: ["staff.iban"], why: "Pays <June>." },
    };
    const { files } = await sealedBundle({
      ...{ org: "moreau", app: "lea.pay", version: "1.0.0", data: [asks] },
      migrations: [["20261225000000_staff.sql", 'CREATE TABLE "staff" ("id" TEXT PRIMARY KEY);']],
    });
    const installed = await worker.fetch("/__test/install?org=moreau", {
      method: "POST",
      body: JSON.stringify({ files, update: { seq: 1 } }),
    });
    expect(await installed.json()).toMatchObject({ ok: true });

    const agreements = "/v1/orgs/moreau/agreements";
    const given = async () => (await lea.call("GET", agreements)).body.agreements;
    const terms = { app: "lea.pay", domain: asks.domain, days: 30, perDay: 5 };
    const ask = async () => {
      const asked = await lea.call("POST", agreements, terms);
      expect(asked).toMatchObject({ status: 202, body: { app: "lea.pay", agreement: null } });
      return new URL(String(asked.body.sign));
    };
    const signPage = async (path: string, body: unknown, who: Dev) => {
      const reply = await at(`${ACCOUNT}${path}`, {
        method: "POST",
        cookie: who.cookie,
        headers: { origin: ACCOUNT, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await reply.json()) as { ok?: boolean; challenge: string; rpId: string };
    };
    const signed = async (who: Dev, passkey: SoftPasskey, challenge: string) =>
      signPage(
        "/agree/sign",
        {
          credential: await get(passkey, {
            challenge,
            origin: ACCOUNT,
            rpId: "console.forgeron.test",
          }),
        },
        who,
      );

    const url = await ask();
    const request = url.searchParams.get("request");
    // The command alone opens nothing.
    expect(await given()).toEqual([{ ...asks, app: "lea.pay", agreement: null }]);
    const shown = await (await at(url.href, { cookie: lea.cookie })).text();
    for (const text of ["staff.iban", "For 30 days, 5 rows a day at most.", "Pays &lt;June&gt;."])
      expect(shown.replaceAll("<!-- -->", "")).toContain(text);
    // Another account neither reads nor signs it, and another's passkey does not either.
    expect((await at(url.href, { cookie: sam.cookie })).status).toBe(404);
    expect(await signPage("/agree/options", { request }, sam)).toMatchObject({ ok: false });
    const options = async () => (await signPage("/agree/options", { request }, lea)).challenge;
    expect(await signed(lea, sam.passkey, await options())).toMatchObject({ ok: false });
    expect(await signed(sam, lea.passkey, await options())).toMatchObject({ ok: false });
    // A challenge of the sign-in agrees to nothing.
    const signIn = (await (await page("/passkey/sign-in/options", {})).json()) as {
      challenge: string;
    };
    expect(await signed(lea, lea.passkey, signIn.challenge)).toMatchObject({ ok: false });
    expect(await given()).toMatchObject([{ agreement: null }]);

    const [once, twice] = [await options(), await options()];
    expect(await signed(lea, lea.passkey, once)).toEqual({ ok: true });
    expect(await given()).toMatchObject([
      { agreement: { mode: "write", fields: asks.fields, per_day: 5, until: expect.any(String) } },
    ]);
    // One request, one signature.
    expect(await signed(lea, lea.passkey, twice)).toMatchObject({ ok: false });
    // The history keeps what was signed: the challenge is the hash of the terms.
    const history = (await org("installHistory", "lea.pay")).result as {
      action: string;
      proof?: { statement: string; clientDataJSON: string };
    }[];
    const proof = history.find((e) => e.action === "agreement")!.proof!;
    expect(JSON.parse(proof.statement)).toMatchObject({ ...asks, ...terms, org: "moreau" });
    const client = JSON.parse(Buffer.from(proof.clientDataJSON, "base64url").toString());
    expect(client.challenge).toBe(createHash("sha256").update(proof.statement).digest("base64url"));
    // Closing them again needs no passkey.
    const end = { app: "lea.pay", domain: asks.domain, ended: true };
    expect((await lea.call("POST", agreements, end)).body.agreements).toMatchObject([
      { agreement: null },
    ]);
  });

  it("moves the date of a theft earlier, never later", async () => {
    const stolen = async (compromisedAt?: string) => {
      const answer = await at(`${ACCOUNT}/v1/operator/revocations/add`, {
        method: "POST",
        headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "device",
          subject: "dev_01JF0000000000000000000ZED",
          reason: "key-compromise",
          ...(compromisedAt === undefined ? {} : { compromisedAt }),
        }),
      });
      expect(await answer.json()).toMatchObject({ ok: true });
      const list = (await (await at(`${ACCOUNT}/v1/revocations`)).json()) as { payload: string };
      const { sequence, entries } = JSON.parse(Buffer.from(list.payload, "base64").toString()) as {
        sequence: number;
        entries: { subject: string; compromisedAt?: string }[];
      };
      const entry = entries.find((e) => e.subject === "dev_01JF0000000000000000000ZED");
      return { sequence, since: entry?.compromisedAt };
    };
    const first = await stolen("2026-12-10T00:00:00Z");
    expect(first.since).toBe("2026-12-10T00:00:00Z");
    expect(await stolen("2026-12-12T00:00:00Z")).toEqual(first);
    expect(await stolen()).toEqual(first);
    expect(await stolen("2026-12-08T00:00:00Z")).toEqual({
      sequence: first.sequence + 1,
      since: "2026-12-08T00:00:00Z",
    });
  });
});
