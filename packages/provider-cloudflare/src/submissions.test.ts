/**
 * The Developer Program in workerd, end to end: a developer joins it and publishes an app from
 * the CLI (its source by digest, sealed by their device), Forgeron Cloud builds and seals it for
 * every Organization, the release sits private on their profile, they share it, make it public,
 * and ask for the Marketplace, where Forgeron decides with a T-code (the operator's review
 * calls) or lists it at once when a new version asks for nothing new.
 */
import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BundleSchema, bundleDigest } from "@stackforge/contracts/bundle";
import { readZip } from "./zip.ts";
import { create } from "../test/authenticator.ts";
import { deployCloud, notesBundle, publisherSeal } from "../test/deploy.ts";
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
    await page("/passkey/create/options", { handle, name: handle, email: `${handle}@dev.test` })
  ).json()) as { challenge: string; rpId: string };
  const made = await create("ES256", {
    origin: ACCOUNT,
    rpId: options.rpId,
    challenge: options.challenge,
  });
  const created = await page("/passkey/create", { credential: made.response });
  const cookie = (created.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  // Its address proven, the account signs in to the console.
  const mails = (await (await worker.fetch("/__test/mail")).json()) as {
    to: string;
    text: string;
  }[];
  const code = /: (\d{6})\n/.exec(
    mails.filter((m) => m.to === `${handle}@dev.test`).at(-1)?.text ?? "",
  )?.[1];
  await at(`${ACCOUNT}/email/verify`, {
    method: "POST",
    cookie,
    headers: { origin: ACCOUNT, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: code ?? "" }).toString(),
  });
  const console_ = (path: string, fields?: Record<string, string>) =>
    at(`${ACCOUNT}${path}`, {
      cookie,
      ...(fields === undefined
        ? {}
        : {
            method: "POST",
            headers: { origin: ACCOUNT, "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams(fields).toString(),
          }),
    });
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
  return { call, console: console_, device, signBytes };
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

/** `stackforge publish`, as the CLI drives it: open, upload, start, follow, seal what was built. */
async function publish(dev: Dev, version: string, app = "lea.notes") {
  const { files, listed } = await source(version);
  const opened = await dev.call("POST", "/v1/submissions", {
    app,
    files: listed,
    note: "Notes for the whole team.",
  });
  expect(opened.status).toBe(201);
  expect(opened.body).toMatchObject({ target: "profile" });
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
  if (state.state === "waiting-seal") {
    const { seal } = state.needs as { seal: { statement: string } };
    state = (
      await dev.call("POST", `/v1/submissions/${id}/seal`, await publisherSeal(dev, seal.statement))
    ).body;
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
  it("publishes on the profile, shares, goes public, and reaches the Marketplace", async () => {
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

    // Someone else's identifier, and the reserved one, are refused.
    for (const app of ["eve.notes", "forgeron.notes"]) {
      const refused = await lea.call("POST", "/v1/submissions", {
        app,
        files: (await source("1.0.0")).listed,
      });
      expect(refused).toMatchObject({ status: 403, body: { error: { code: "SF6022" } } });
    }

    // Publishing builds it and puts a private release on the profile.
    const first = await publish(lea, "1.0.0");
    expect(first.state).toMatchObject({ state: "published", version: "1.0.0", publisher: "lea" });
    const profile = (await lea.call("GET", "/v1/apps")).body as unknown as {
      apps: {
        app: string;
        visibility: string;
        share: string | null;
        releases: { provenance: string; seal: Record<string, string> }[];
      }[];
    };
    expect(profile.apps).toEqual([
      expect.objectContaining({ app: "lea.notes", visibility: "private", share: null }),
    ]);
    // The developer's seal is the device's signature over the call, and its body is kept.
    const seal = profile.apps[0]?.releases[0]?.seal ?? {};
    expect(profile.apps[0]?.releases[0]?.provenance).toBe("forgeron-cloud");
    expect(seal).toMatchObject({
      method: "POST",
      path: "/v1/submissions",
      bodySha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      signature: expect.any(String),
      publicKey: expect.any(String),
    });
    const key = await crypto.subtle.importKey(
      "raw",
      Buffer.from(seal.publicKey ?? "", "base64url"),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    expect(
      await crypto.subtle.verify(
        { name: "Ed25519" },
        key,
        Buffer.from(seal.signature ?? "", "base64url"),
        new TextEncoder().encode(
          `stackforge-call\n${seal.method} ${seal.path}\n${seal.bodySha256}\n${seal.device}\n${seal.at}`,
        ),
      ),
    ).toBe(true);

    // The same version is on the profile once.
    const twice = await publish(lea, "1.0.0");
    expect(twice.state).toMatchObject({ state: "failed" });
    expect(String(twice.state.error)).toContain("SF6024");

    // Private: only the developer's Organizations install it.
    const rita = await developer("rita");
    for (const [handle, who] of [
      ["atelier", rita],
      ["moreaulab", lea],
    ] as const)
      expect(
        (
          await who.call("POST", "/v1/organizations/create", {
            handle,
            name: handle,
            adminEmail: `${handle}@test.test`,
          })
        ).status,
      ).toBe(200);
    expect(await control("installRelease", "atelier", "lea.notes", "per_rita")).toMatchObject({
      ok: false,
    });
    expect(await control("installRelease", "moreaulab", "lea.notes", "per_lea")).toEqual({
      ok: true,
      version: "1.0.0",
    });

    // Shared: with the link's secret. A new secret ends the old link.
    const shared = (await lea.call("POST", "/v1/apps/lea.notes/visibility", {
      visibility: "shared",
    })) as unknown as { body: { share: string; visibility: string } };
    expect(shared.body.visibility).toBe("shared");
    expect(shared.body.share).toHaveLength(16);
    expect(
      await control("installRelease", "atelier", "lea.notes", "per_rita", "nope"),
    ).toMatchObject({
      ok: false,
    });
    const rotated = (await lea.call("POST", "/v1/apps/lea.notes/share", {})).body as {
      share: string;
    };
    expect(rotated.share).not.toBe(shared.body.share);
    expect(
      await control("installRelease", "atelier", "lea.notes", "per_rita", shared.body.share),
    ).toMatchObject({ ok: false });
    expect(
      await control("installRelease", "atelier", "lea.notes", "per_rita", rotated.share),
    ).toEqual({ ok: true, version: "1.0.0" });

    // The install page: hidden while private or without the link, open with it.
    const secret = rotated.share;
    expect((await at(`${ACCOUNT}/m/lea.notes`)).status).toBe(404);
    expect((await at(`${ACCOUNT}/m/lea.notes?share=wrong`)).status).toBe(404);
    const opened = await at(`${ACCOUNT}/m/lea.notes?share=${secret}`);
    expect(opened.status).toBe(200);
    expect(await opened.text()).toContain("Install on forgeron.sh");
    // The button asks to sign in first, then comes back to the Organization choice.
    const signedOut = await at(`${ACCOUNT}/m/lea.notes/install?share=${secret}`);
    expect(signedOut.status).toBe(200);
    expect(await signedOut.text()).not.toContain("Where do you want to install it?");
    // A member installs from it, in an Organization of theirs.
    const viaPage = await rita.console("/m/lea.notes/install", {
      org: "atelier",
      share: secret,
    });
    expect(viaPage.headers.get("location")).toBe("/orgs/atelier/apps");
    expect(await (await rita.console(`/m/lea.notes/install?share=${secret}`)).text()).toContain(
      "Where do you want to install it?",
    );

    // Public, then the Marketplace: the first version is read by a person.
    expect(
      (await lea.call("POST", "/v1/marketplace", { app: "lea.notes", note: "Please." })).body,
    ).toMatchObject({ error: { code: "SF6027" } });
    expect(
      (await lea.call("POST", "/v1/apps/lea.notes/visibility", { visibility: "marketplace" })).body,
    ).toMatchObject({ error: { code: "SF6028" } });
    await lea.call("POST", "/v1/apps/lea.notes/visibility", { visibility: "public" });
    const profilePage = await at(`${ACCOUNT}/@lea`);
    expect(profilePage.status).toBe(200);
    expect(await profilePage.text()).toContain("lea.notes");
    expect((await at(`${ACCOUNT}/m/lea.notes`)).status).toBe(200);
    expect((await at(`${ACCOUNT}/@nobody`)).status).toBe(404);
    const asked = (await lea.call("POST", "/v1/marketplace", {
      app: "lea.notes",
      note: "Notes for the whole team.",
    })) as unknown as { status: number; body: { id: string; state: string; listed: boolean } };
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ state: "in-review", listed: false, target: "marketplace" });
    const id = asked.body.id;
    expect(
      (await lea.call("POST", "/v1/marketplace", { app: "lea.notes", note: "again" })).body,
    ).toMatchObject({ error: { code: "SF6023" } });

    const queue = await operator("list", {});
    expect(queue.waiting).toEqual([
      expect.objectContaining({ id, app: "lea.notes", note: "Notes for the whole team." }),
    ]);
    expect(await operator("decide", { id, code: "T-401", reason: "" })).toMatchObject({
      ok: false,
      message: expect.stringContaining("Say why"),
    });
    expect(await operator("decide", { id, code: "T-200", reason: "" })).toMatchObject({ ok: true });
    expect(await control("listings")).toEqual([
      expect.objectContaining({ app_id: "lea.notes", version: "1.0.0", publisher: "lea" }),
    ]);
    expect(
      ((await lea.call("GET", "/v1/apps/lea.notes")).body as { visibility: string }).visibility,
    ).toBe("marketplace");

    // A new version asking for nothing new is listed at once, without a review.
    expect((await publish(lea, "1.1.0")).state).toMatchObject({ state: "published" });
    const auto = (await lea.call("POST", "/v1/marketplace", {
      app: "lea.notes",
      note: "",
    })) as unknown as {
      body: { state: string; listed: boolean; decision: { code: string; by: string } };
    };
    expect(auto.body).toMatchObject({
      state: "published",
      listed: true,
      decision: { code: "T-200", by: "forgeron" },
    });
    expect(await control("listings")).toEqual([
      expect.objectContaining({ app_id: "lea.notes", version: "1.1.0" }),
    ]);
    expect(await control("installListing", "atelier", "lea.notes", "per_rita")).toEqual({
      ok: true,
      version: "1.1.0",
    });

    // The console draws the same: the apps, one app with its ladder, and the forms act.
    const apps = await (await lea.console("/developer/apps")).text();
    expect(apps).toContain("lea.notes");
    const detail = await lea.console("/developer/apps/lea.notes");
    expect(detail.status).toBe(200);
    expect(await detail.text()).toContain("Sealed by your device");
    expect(
      (
        await lea.console("/developer/apps/visibility", { app: "lea.notes", visibility: "shared" })
      ).headers.get("location"),
    ).toBe("/developer/apps/lea.notes");
    expect(
      ((await lea.call("GET", "/v1/apps/lea.notes")).body as { visibility: string }).visibility,
    ).toBe("shared");
    expect(await control("listings")).toEqual([]);
    await lea.console("/developer/apps/visibility", { app: "lea.notes", visibility: "public" });
    expect((await lea.console("/developer/submissions")).status).toBe(200);

    // Leaving the Marketplace takes the app out of it; the profile keeps it.
    await lea.call("POST", "/v1/apps/lea.notes/visibility", { visibility: "private" });
    expect(await control("listings")).toEqual([]);

    const leaAccount = (
      (await lea.call("GET", "/v1/developer")).body as unknown as { developer: { account: string } }
    ).developer.account;
    await lea.call("POST", "/v1/apps/lea.notes/visibility", { visibility: "public" });
    // Partner: asked from the profile, decided by Forgeron, shown on the public pages.
    expect((await lea.call("POST", "/v1/partner", { note: " " })).body).toMatchObject({
      error: { code: "SF6031" },
    });
    expect((await lea.call("POST", "/v1/partner", { note: "Moreau SAS, 12 people." })).status).toBe(
      201,
    );
    expect((await lea.call("GET", "/v1/developer")).body).toMatchObject({
      partner: { state: "asking" },
    });
    expect(await control("decidePartner", leaAccount, false, "", "@forgeron")).toMatchObject({
      ok: false,
    });
    expect(await control("decidePartner", leaAccount, true, "", "@forgeron")).toEqual({ ok: true });
    expect(await (await at(`${ACCOUNT}/@lea`)).text()).toContain("Partner");
    expect(await (await at(`${ACCOUNT}/m/lea.notes`)).text()).toContain("Partner");
    expect((await lea.call("POST", "/v1/partner", { note: "again" })).body).toMatchObject({
      error: { code: "SF6030" },
    });

    // Production without our build: the developer's own bundle, counter-signed by Forgeron.
    const mine = await notesBundle("2.0.0");
    const archive = new Uint8Array(mine);
    const read = await readZip(archive as Uint8Array<ArrayBuffer>);
    if (!read.ok) throw new Error("the fixture does not unzip");
    const index = BundleSchema.parse(
      JSON.parse(new TextDecoder().decode(read.files.get("bundle.json"))),
    );
    const bundle = await bundleDigest(index);
    expect((await lea.call("PUT", `/v1/blobs/${sha256(archive)}`, archive)).status).toBe(200);
    const claim = (errors: number, digest: string) => ({
      analyzer: "0.0.0",
      errors,
      warnings: 2,
      bundle: digest,
    });
    const send = (analysis: unknown, app = "lea.notes") =>
      lea.call("POST", "/v1/countersign", { app, bundle: sha256(archive), analysis });
    expect((await send(claim(1, bundle))).body).toMatchObject({ error: { code: "SF7014" } });
    expect((await send(claim(0, `sha256:${"0".repeat(64)}`))).body).toMatchObject({
      error: { code: "SF7014" },
    });
    expect((await send(claim(0, bundle), "eve.notes")).body).toMatchObject({
      error: { code: "SF6022" },
    });
    const countersigned = await send(claim(0, bundle));
    expect(countersigned.status).toBe(200);
    const done = countersigned.body as unknown as {
      digest: string;
      version: string;
      signature: {
        subject: string;
        signatures: { role: string; dsseEnvelope: { payload: string } }[];
      };
    };
    expect(done).toMatchObject({ digest: bundle, version: "2.0.0" });
    expect(done.signature.subject).toBe(bundle);
    // Its statement says the developer built it (not Forgeron's build worker).
    const statement = JSON.parse(
      Buffer.from(done.signature.signatures[0]?.dsseEnvelope.payload ?? "", "base64").toString(),
    ) as { predicate: { signer: { via: string; identity: string } } };
    expect(statement.predicate.signer).toEqual({ via: "workstation", identity: "@lea" });
    expect(await control("countersigned", leaAccount)).toEqual([
      expect.objectContaining({ digest: bundle, version: "2.0.0", via: "workstation" }),
    ]);

    // A CI job: a service key uploads the bundle and has it counter-signed, nothing else.
    const made = await lea.call("POST", "/v1/service-keys", { name: "github actions" });
    expect(made.status).toBe(201);
    const { key: ciKey, secret: ciSecret } = made.body as unknown as {
      key: { id: string };
      secret: string;
    };
    expect(ciSecret.startsWith("sfk_")).toBe(true);
    expect(JSON.stringify((await lea.call("GET", "/v1/service-keys")).body)).not.toContain(
      ciSecret,
    );
    const bearer = (method: string, path: string, body: BodyInit | null, token = ciSecret) =>
      at(`${ACCOUNT}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === null ? {} : { body }),
      });
    expect((await bearer("PUT", `/v1/blobs/${sha256(archive)}`, archive)).status).toBe(200);
    const ci = await bearer(
      "POST",
      "/v1/countersign",
      JSON.stringify({
        app: "lea.notes",
        bundle: sha256(archive),
        analysis: claim(0, bundle),
      }),
    );
    expect(ci.status).toBe(200);
    expect(await control("countersigned", leaAccount)).toEqual([
      expect.objectContaining({ digest: bundle, via: "service-key" }),
    ]);
    expect((await bearer("GET", "/v1/apps", null)).status).toBe(403);
    expect((await bearer("POST", "/v1/countersign", "{}", "sfk_nope")).status).toBe(401);
    expect((await lea.call("DELETE", `/v1/service-keys/${ciKey.id}`)).status).toBe(200);
    expect((await bearer("POST", "/v1/countersign", "{}")).status).toBe(401);
    expect((await lea.call("DELETE", `/v1/service-keys/${ciKey.id}`)).status).toBe(404);
  }, 90_000);
});
