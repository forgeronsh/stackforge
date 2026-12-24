/**
 * The deploy API of Forgeron Cloud (C7), under `/v1/` of the account address: what
 * `stackforge deploy`, `rollback` and `status` call. Every call is signed by the developer's
 * device (`SIGNED_CALL`), whatever its method; an error is an `ApiError` with an SF code.
 *
 *   POST /v1/orgs/{org}/apps/{app}/deploys     a deploy, and the files Forgeron Cloud lacks
 *   PUT  /v1/blobs/{digest}                    one file, raw
 *   POST /v1/deploys/{id}/start                build once every file is there
 *   GET  /v1/deploys/{id}                      where it is
 *   GET  /v1/deploys/{id}/events?after=<seq>   what happened since, NDJSON
 *   POST /v1/deploys/{id}/seal                 the developer's seal (role publisher)
 *   POST /v1/deploys/{id}/confirm              the destructive migrations accepted
 *   POST /v1/deploys/{id}/cancel
 *   POST /v1/orgs/{org}/apps/{app}/rollbacks   back to a version the Organization keeps
 *   GET  /v1/orgs/{org}/apps/{app}             the version live, those kept, the address
 *   GET  /v1/orgs/{org}/apps/{app}/logs?filter=<json>      its runs with their log lines
 *   GET  /v1/orgs/{org}/apps/{app}/logs/{run}              one run in full
 *   GET  /v1/orgs/{org}/apps/{app}/metrics?filter=<json>   how it runs, by minute or hour
 *   GET  /v1/orgs/{org}/apps/{app}/errors                  its errors, grouped
 *   GET  /v1/orgs/{org}/apps/{app}/versions/{version}/bundle   its sealed .sfb
 */
import { IN_TOTO_PAYLOAD_TYPE, SignatureEntrySchema } from "@stackforge/contracts/bundle";
import {
  DeployConfirmSchema,
  DeployRequestSchema,
  DeploySealSchema,
  RollbackRequestSchema,
  deployRequestProblems,
} from "@stackforge/contracts/deploy";
import { MetricsFilter, RunFilter } from "@stackforge/contracts/host-api";
import { preAuthEncoding } from "@stackforge/contracts/trust";
import { fromBase64, ulid } from "@stackforge/host-core";

import type { AccountsObject } from "./accounts.ts";
import type { TelemetryOp } from "./admin.ts";
import type { ControlObject } from "./control.ts";
import { appOrigin } from "./address.ts";
import { blobKey, type BlobStore, type DeployObject, type DeployOrgHost } from "./deploys.ts";
import { NO_STORE } from "./http.ts";
import { writeZip } from "./zip.ts";

/** What the deploy API reaches. */
export interface DeployDoor {
  deploy(id: string): DurableObjectStub<DeployObject>;
  blobs(): BlobStore | null;
  orgHost(org: string): DeployOrgHost;
}

/** The headers of a call signed by the device (as `SIGNED_CALL` in account.ts). */
const DEVICE = "x-stackforge-device";
const AT = "x-stackforge-at";
const SIGNATURE = "x-stackforge-signature";

/** The largest file of a deploy, and the largest JSON body. */
export const BLOB_BYTES = 64 * 1024 * 1024;
const JSON_BYTES = 8 * 1024 * 1024;

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const DEPLOY_ID = /^dep_[0-9A-HJKMNP-TV-Z]{26}$/;

/** An `ApiError` (C7). */
export function apiError(
  status: number,
  code: string,
  message: string,
  extra: { retryable?: boolean; missing?: string[] } = {},
): Response {
  return Response.json(
    {
      error: { code, status, message, retryable: extra.retryable ?? false },
      ...(extra.missing ? { missing: extra.missing } : {}),
    },
    { status, headers: NO_STORE },
  );
}

const ok = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

async function verifyEd25519(rawKey: Uint8Array, message: Uint8Array, signature: Uint8Array) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Uint8Array.from(rawKey),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      Uint8Array.from(signature),
      Uint8Array.from(message),
    );
  } catch {
    return false;
  }
}

/** The domain of the console's address (`console.<domain>`), the apps' too. */
const domainOf = (url: URL) => url.hostname.slice(url.hostname.indexOf(".") + 1);

/**
 * Reads a call of the CLI and checks the device's signature over it: the body and who signed
 * it, or the refusal to send back.
 */
export async function signedCall(
  request: Request,
  url: URL,
  accounts: DurableObjectStub<AccountsObject>,
): Promise<
  | Response
  | {
      raw: Uint8Array<ArrayBuffer>;
      signed: { account: string; handle: string };
      /** What the device signed, to keep as a seal: the call itself. */
      proof: {
        device: string;
        at: string;
        signature: string;
        method: string;
        path: string;
        bodySha256: string;
      };
    }
> {
  const raw = new Uint8Array(await request.arrayBuffer());
  const isBlob = url.pathname.startsWith("/v1/blobs/");
  if (raw.length > (isBlob ? BLOB_BYTES : JSON_BYTES))
    return apiError(413, "SF7011", "The body is larger than Forgeron Cloud takes.");
  const proof = {
    device: request.headers.get(DEVICE) ?? "",
    at: request.headers.get(AT) ?? "",
    signature: request.headers.get(SIGNATURE) ?? "",
    method: request.method,
    path: url.pathname,
    bodySha256: hex(await crypto.subtle.digest("SHA-256", raw)),
  };
  const signed = await accounts.authorizeCall(proof);
  if (!signed.ok)
    return apiError(401, "SF0015", `This device is not signed in (${signed.reason}).`);
  return { raw, signed: { account: signed.account, handle: signed.handle }, proof };
}

/** `PUT /v1/blobs/{digest}` by a service key: the same check, no device. */
export async function serviceBlob(
  request: Request,
  path: string,
  door: DeployDoor,
): Promise<Response> {
  const digest = decodeURIComponent(path.slice("/v1/blobs/".length));
  if (!DIGEST.test(digest)) return apiError(400, "SF7001", "This is not a sha256 digest.");
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > BLOB_BYTES) return apiError(413, "SF7011", "The file is too large.");
  if (`sha256:${hex(await crypto.subtle.digest("SHA-256", raw))}` !== digest)
    return apiError(400, "SF7001", "The file does not match its digest.");
  const store = door.blobs();
  if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
  await store.put(blobKey(digest), raw);
  return ok({ digest, size: raw.length });
}

/** Which reading of an app's logs a path asks for, its filter checked; null for another path. */
function telemetryRead(
  parts: string[],
  url: URL,
):
  | { ok: true; op: TelemetryOp; args: Record<string, unknown> }
  | { ok: false; message: string }
  | null {
  const [what, run, ...rest] = parts;
  if (rest.length > 0) return null;
  if (what === "logs" && run !== undefined) {
    try {
      return { ok: true, op: "admin.logs.run", args: { run: decodeURIComponent(run) } };
    } catch {
      return { ok: false, message: "The run is not written as an address." };
    }
  }
  if (run !== undefined) return null;
  if (what === "errors") return { ok: true, op: "admin.errors.list", args: {} };
  if (what !== "logs" && what !== "metrics") return null;
  let filter: unknown;
  try {
    filter = JSON.parse(url.searchParams.get("filter") ?? "{}");
  } catch {
    return { ok: false, message: "The filter is not JSON." };
  }
  const parsed = (what === "logs" ? RunFilter : MetricsFilter).safeParse(filter);
  if (!parsed.success)
    return { ok: false, message: `The filter is malformed: ${parsed.error.message}` };
  return {
    ok: true,
    op: what === "logs" ? "admin.logs.search" : "admin.metrics.get",
    args: parsed.data,
  };
}

/**
 * The sealed bundle of a version the Organization keeps, live or waiting, as a .sfb: from the
 * deploy that brought it, found by the digest the Org Host installed. `null` when it keeps no
 * such version, or got it otherwise (the Marketplace).
 */
async function sealedArchive(door: DeployDoor, org: string, app: string, version: string) {
  const host = door.orgHost(org);
  const state = await host.installState(app);
  const releases = [state?.current, state?.pending?.release, ...(state?.kept ?? [])];
  const digest = releases.find((r) => r?.version === version)?.digest;
  if (digest === undefined) return null;
  for (const { id } of (await host.deploys(100)).filter((d) => d.app === app)) {
    const deploy = door.deploy(id);
    if ((await deploy.view()).bundle?.digest !== digest) continue;
    const files = await deploy.sealed();
    if (files === null) continue;
    return writeZip(
      Object.entries(files)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([path, bytes]) => ({ path, bytes })),
    );
  }
  return null;
}

export async function deployApi(
  request: Request,
  url: URL,
  accounts: DurableObjectStub<AccountsObject>,
  control: DurableObjectStub<ControlObject>,
  door: DeployDoor,
): Promise<Response> {
  const call = await signedCall(request, url, accounts);
  if (call instanceof Response) return call;
  const { raw, signed } = call;
  const device = request.headers.get(DEVICE) ?? "";
  const identity = `@${signed.handle}`;
  const body = (): unknown => {
    try {
      return JSON.parse(new TextDecoder().decode(raw) || "{}");
    } catch {
      return undefined;
    }
  };
  const owns = async (org: string) =>
    (await control.organizations(signed.account)).some((o) => o.handle === org);
  const parts = url.pathname.split("/").slice(2);

  // PUT /v1/blobs/{digest}
  if (parts[0] === "blobs" && parts.length === 2) {
    if (request.method !== "PUT") return apiError(405, "SF7001", "PUT a file.");
    const digest = decodeURIComponent(parts[1] ?? "");
    if (!DIGEST.test(digest)) return apiError(400, "SF7001", "This is not a sha256 digest.");
    if (`sha256:${hex(await crypto.subtle.digest("SHA-256", raw))}` !== digest)
      return apiError(400, "SF7001", "The file does not match its digest.");
    const store = door.blobs();
    if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
    await store.put(blobKey(digest), raw);
    return ok({ digest, size: raw.length });
  }

  // /v1/orgs/{org}/apps/{app}[/deploys|/rollbacks]
  if (parts[0] === "orgs" && parts[2] === "apps" && parts.length >= 4) {
    const org = parts[1] ?? "";
    const app = parts[3] ?? "";
    if (!(await owns(org)))
      return apiError(
        403,
        "SF7002",
        `You cannot deploy to ${org}: it is not an Organization of your account.`,
      );
    // What runs in the Organization is its owner's to read, whoever made the app.
    const read = request.method === "GET" ? telemetryRead(parts.slice(4), url) : null;
    if (read !== null) {
      if (!read.ok) return apiError(400, "SF7001", read.message);
      const found = await door.orgHost(org).readTelemetry(app, read.op, read.args);
      return found === null
        ? apiError(404, "SF7001", `There is no app ${app} in ${org}.`)
        : ok(found);
    }
    const [owner] = app.split(".");
    if (owner !== org && owner !== signed.handle)
      return apiError(
        403,
        "SF7002",
        `${app} belongs to ${owner}, neither to ${org} nor to you (@${signed.handle}).`,
      );
    const domain = domainOf(url);
    if (parts.length === 5 && parts[4] === "deploys" && request.method === "POST") {
      const parsed = DeployRequestSchema.safeParse(body());
      if (!parsed.success)
        return apiError(400, "SF7001", `The deploy request is malformed: ${parsed.error.message}`);
      const deployRequest = parsed.data;
      if (deployRequest.organization !== org || deployRequest.app !== app)
        return apiError(400, "SF7001", "The request names another Organization or app.");
      const problems = deployRequestProblems(deployRequest);
      if (problems.includes("source_too_large"))
        return apiError(413, "SF7011", "The source is larger than a deploy allows (200 MB).");
      if (problems.length > 0)
        return apiError(400, "SF7001", `The deploy request is malformed: ${problems.join(", ")}.`);
      if (deployRequest.from.kind !== "source")
        return apiError(400, "SF7001", "Only a deploy from source is taken for now.");
      const store = door.blobs();
      if (store === null) return apiError(503, "SF7009", "Forgeron Cloud keeps no files.");
      const digests = [...new Set(deployRequest.from.files.map((f) => f.digest))];
      const missing: string[] = [];
      for (const digest of digests) if (!(await store.has(blobKey(digest)))) missing.push(digest);
      const id = `dep_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
      const deploy = await door.deploy(id).create({
        id,
        account: signed.account,
        identity,
        request: deployRequest,
        domain,
        url: `${url.origin}/v1/deploys/${id}`,
        missing,
      });
      await door.orgHost(org).recordDeploy(id, app);
      return ok(deploy, 201);
    }
    if (parts.length === 5 && parts[4] === "rollbacks" && request.method === "POST") {
      const parsed = RollbackRequestSchema.safeParse(body());
      if (!parsed.success)
        return apiError(
          400,
          "SF7001",
          `The rollback request is malformed: ${parsed.error.message}`,
        );
      const result = await door
        .orgHost(org)
        .rollbackInstall(
          app,
          parsed.data.to,
          parsed.data.restore === "before-migration" ? "before-migration" : "code-only",
        );
      const id = `dep_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
      const deploy = await door.deploy(id).rolledBack({
        id,
        account: signed.account,
        identity,
        organization: org,
        app,
        to: parsed.data.to,
        url: `${url.origin}/v1/deploys/${id}`,
        domain,
        result,
      });
      await door.orgHost(org).recordDeploy(id, app);
      return ok(deploy, result.ok ? 201 : 409);
    }
    if (parts.length === 7 && parts[4] === "versions" && parts[6] === "bundle") {
      if (request.method !== "GET") return apiError(405, "SF7001", "GET a bundle.");
      const version = decodeURIComponent(parts[5] ?? "");
      const archive = await sealedArchive(door, org, app, version);
      if (archive === null)
        return apiError(
          404,
          "SF7001",
          `${org} keeps no ${app} ${version} that was deployed to it.`,
        );
      return new Response(archive, {
        headers: { ...NO_STORE, "content-type": "application/octet-stream" },
      });
    }
    if (parts.length === 4 && request.method === "GET") {
      const host = door.orgHost(org);
      const state = await host.installState(app);
      const history = await host.installHistory(app);
      const slug = app.slice(app.indexOf(".") + 1);
      const release = (r: { version: string; digest: string; receivedAt: string } | null) =>
        r === null ? null : { version: r.version, digest: r.digest, receivedAt: r.receivedAt };
      return ok({
        organization: org,
        app,
        address: `${appOrigin(slug, org, domain)}/`,
        live: release(state?.current ?? null),
        waiting: state?.pending ? release(state.pending.release) : null,
        kept: (state?.kept ?? []).map((r) => release(r)),
        history: history.slice(-20),
      });
    }
    return apiError(404, "SF7001", "Nothing here.");
  }

  // /v1/deploys/{id}[/start|/events|/seal|/confirm|/cancel]
  if (parts[0] === "deploys" && parts.length >= 2) {
    const id = parts[1] ?? "";
    if (!DEPLOY_ID.test(id)) return apiError(404, "SF7001", "There is no such deploy.");
    const deploy = door.deploy(id);
    if ((await deploy.owner()) !== signed.account)
      return apiError(404, "SF7001", "There is no such deploy.");
    const action = parts[2];
    if (action === undefined && request.method === "GET") return ok(await deploy.advance());
    if (action === "events" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? "0");
      await deploy.advance();
      const events = await deploy.events(Number.isFinite(after) ? after : 0);
      return new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(""), {
        headers: { ...NO_STORE, "content-type": "application/x-ndjson" },
      });
    }
    if (request.method !== "POST") return apiError(405, "SF7001", "Not a call of a deploy.");
    if (action === "start") {
      const started = await deploy.start();
      if (!started.ok)
        return apiError(409, started.code, started.message, {
          retryable: started.code === "SF7003",
          ...(started.missing ? { missing: started.missing } : {}),
        });
      return ok(started.deploy);
    }
    if (action === "seal") {
      const parsed = DeploySealSchema.safeParse(body());
      if (!parsed.success) return apiError(400, "SF7001", "The seal is malformed.");
      const entry = SignatureEntrySchema.parse(parsed.data.entry);
      // The developer's seal names this device, and this device signed it.
      const material = entry.verificationMaterial;
      if (!("publicKey" in material) || material.publicKey.hint !== device)
        return apiError(400, "SF6003", "The seal must name the device that sends it.");
      const key = await accounts.devicePublicKey(device);
      const sig = entry.dsseEnvelope.signatures[0]?.sig ?? "";
      const message = preAuthEncoding(IN_TOTO_PAYLOAD_TYPE, fromBase64(entry.dsseEnvelope.payload));
      if (key === null || !(await verifyEd25519(fromBase64(key), message, fromBase64(sig))))
        return apiError(400, "SF6003", "The seal does not verify with this device's key.");
      const sealed = await deploy.seal(entry);
      if (!sealed.ok) return apiError(409, sealed.code, sealed.message);
      return ok(sealed.deploy);
    }
    if (action === "confirm") {
      const parsed = DeployConfirmSchema.safeParse(body());
      if (!parsed.success) return apiError(400, "SF7001", "Name the migrations you confirm.");
      const confirmed = await deploy.confirm(parsed.data.migrations);
      if (!confirmed.ok) return apiError(409, confirmed.code, confirmed.message);
      return ok(confirmed.deploy);
    }
    if (action === "cancel") return ok(await deploy.cancel());
    return apiError(404, "SF7001", "Nothing here.");
  }
  return apiError(404, "SF7001", "Nothing here.");
}
