/**
 * The Developer Program's calls of the CLI, under `/v1/` of the console's address, each signed
 * by the developer's device like the deploy API (`deploy-api.ts` checks the signature first):
 *
 *   GET  /v1/developer                       the account's place in the Developer Program
 *   POST /v1/developer                       joins it, under the publisher's `name`
 *   POST /v1/submissions                     publishes an app on the developer's profile from
 *                                            its source files, sealed by the device that signed
 *                                            this call; the files Forgeron Cloud lacks come back
 *                                            in `missing`, sent with `PUT /v1/blobs/{digest}`
 *   POST /v1/marketplace {app, note}         asks for a place in the Marketplace
 *   POST /v1/seal {app, bundle, analysis}    Forgeron seals a bundle you built; the answer has
 *                                            the certificate your own seal goes with
 *                                            (`/v1/countersign` is its older name)
 *   POST /v1/partner {note}                  asks to become a Partner (Forgeron checks the organization)
 *   GET  /v1/clearances                      the exceptional permissions granted in advance to
 *                                            the account, its Organizations or their apps
 *   GET  /v1/apps                            the apps of the profile, with their releases
 *   POST /v1/apps/{app}/visibility           {visibility}: private, shared or public
 *   POST /v1/apps/{app}/share                a new secret for the share link
 *   GET  /v1/submissions                     the account's submissions, newest first
 *   POST /v1/submissions/{id}/start          build it once every file is there
 *   GET  /v1/submissions/{id}                where it is
 *   POST /v1/submissions/{id}/seal           your seal on what was built (`needs.seal`)
 *   POST /v1/submissions/{id}/withdraw       withdrawn before its review ends (T-900)
 */
import type { AccountsObject } from "./accounts.ts";
import type { Owned } from "./attestations.ts";
import type { ControlObject } from "./control.ts";
import type { DeveloperSeal, SourceFile, Submission, Visibility } from "./developer.ts";
import { apiError, publisherEntry } from "./deploy-api.ts";
import { NO_STORE } from "./http.ts";

const SUBMISSION_ID = /^sub_[0-9A-HJKMNP-TV-Z]{26}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** As many files as a deploy takes, and its 200 MB of source. */
const MAX_FILES = 10_000;
const MAX_SOURCE = 200 * 1024 * 1024;

const ok = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** A submission as the CLI reads it: no source list, no storage paths. */
function publicSubmission(s: Submission) {
  return {
    id: s.id,
    target: s.target,
    app: s.app,
    version: s.version,
    state: s.state,
    publisher: s.publisher,
    note: s.note,
    missing: s.state === "uploading" ? s.missing : [],
    digest: s.digest,
    ...(s.sealing === null ? {} : { needs: { seal: s.sealing } }),
    decision: s.decision,
    error: s.error,
    created: s.created,
    updated: s.updated,
  };
}

/** The listed source files, or why they are not taken. */
function sourceFiles(value: unknown): SourceFile[] | string {
  if (!Array.isArray(value) || value.length === 0) return "files lists no file";
  if (value.length > MAX_FILES) return "files lists too many files";
  const files: SourceFile[] = [];
  let total = 0;
  for (const f of value as Record<string, unknown>[]) {
    if (
      typeof f !== "object" ||
      f === null ||
      typeof f.path !== "string" ||
      f.path === "" ||
      f.path.length > 1024 ||
      f.path.startsWith("/") ||
      f.path.split("/").includes("..") ||
      typeof f.digest !== "string" ||
      !DIGEST.test(f.digest) ||
      typeof f.size !== "number" ||
      !Number.isInteger(f.size) ||
      f.size < 0
    )
      return "a file needs a relative path, a sha256 digest and a size";
    total += f.size;
    files.push({ path: f.path, digest: f.digest, size: f.size });
  }
  if (total > MAX_SOURCE) return "source_too_large";
  if (new Set(files.map((f) => f.path)).size !== files.length) return "a path is listed twice";
  return files;
}

export async function submissionsApi(
  request: Request,
  parts: string[],
  signed: { account: string; handle: string },
  control: DurableObjectStub<ControlObject>,
  body: () => unknown,
  sealed: {
    accounts: DurableObjectStub<AccountsObject>;
    raw: Uint8Array<ArrayBuffer>;
    proof: Omit<DeveloperSeal, "publicKey">;
    publicKey: string;
  },
): Promise<Response> {
  const APP = /^[a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62}$/;
  const others = await sealed.accounts.publishesFor(signed.account);
  if (parts[0] === "marketplace" && parts.length === 1) {
    if (request.method !== "POST") return apiError(405, "SF7001", "POST {app, note}.");
    const given = (body() ?? {}) as Record<string, unknown>;
    const requested = await control.requestMarketplace(
      signed.account,
      typeof given.app === "string" ? given.app : "",
      typeof given.note === "string" ? given.note : "",
      others,
    );
    return requested.ok
      ? ok({ ...publicSubmission(requested.submission), listed: requested.listed }, 201)
      : apiError(403, requested.code, requested.message);
  }
  if (parts[0] === "clearances" && parts.length === 1) {
    if (request.method !== "GET") return apiError(405, "SF7001", "GET.");
    const granted = await control.clearancesOf(signed.account, signed.handle);
    return ok({
      clearances: granted.map(({ document, envelope }) => ({ clearance: document, envelope })),
    });
  }
  /** The Organization `app` belongs to, when the account signs for it: its certificate lists it. */
  const ownerOf = async (app: string): Promise<Owned[]> => {
    const owner = await control.owned(app.split(".")[0] ?? "");
    return owner !== null && (await sealed.accounts.vouchedFor(owner, signed.account))
      ? [owner]
      : [];
  };
  if ((parts[0] === "seal" || parts[0] === "countersign") && parts.length === 1)
    return sealBundleCall(
      request,
      body,
      { ...signed, others },
      control,
      "workstation",
      async (app) => sealed.accounts.sealingCertificate(sealed.proof.device, await ownerOf(app)),
    );
  if (parts[0] === "service-keys") {
    if (parts.length === 1 && request.method === "GET")
      return ok({ keys: await control.serviceKeys(signed.account) });
    if (parts.length === 1 && request.method === "POST") {
      const given = (body() ?? {}) as Record<string, unknown>;
      const made = await control.createServiceKey(
        signed.account,
        typeof given.name === "string" ? given.name : "",
      );
      return made.ok
        ? ok({ key: made.key, secret: made.secret }, 201)
        : apiError(made.code === "SF7001" ? 400 : 403, made.code, made.message);
    }
    if (parts.length === 2 && request.method === "DELETE")
      return (await control.revokeServiceKey(signed.account, parts[1] ?? ""))
        ? ok({ revoked: parts[1] })
        : apiError(404, "SF7004", "No such key, or it is already revoked.");
    return apiError(405, "SF7001", "GET, POST {name}, or DELETE /v1/service-keys/{id}.");
  }
  if (parts[0] === "partner" && parts.length === 1) {
    if (request.method !== "POST") return apiError(405, "SF7001", "POST {note}.");
    const given = (body() ?? {}) as Record<string, unknown>;
    const asked = await control.requestPartner(
      signed.account,
      typeof given.note === "string" ? given.note : "",
    );
    return asked.ok ? ok(asked.request, 201) : apiError(403, asked.code, asked.message);
  }
  if (parts[0] === "apps") {
    if (parts.length === 1) {
      if (request.method !== "GET") return apiError(405, "SF7001", "GET.");
      return ok(await control.profileOf(signed.account, others));
    }
    const app = parts[1] ?? "";
    if (!APP.test(app)) return apiError(404, "SF7001", "There is no such app.");
    if (parts.length === 2 && request.method === "GET") {
      const found = await control.profileApp(signed.account, app, others);
      return found === null ? apiError(404, "SF6026", "Not an app of your profile.") : ok(found);
    }
    if (parts.length === 3 && request.method === "POST" && parts[2] === "visibility") {
      const given = (body() ?? {}) as Record<string, unknown>;
      const set = await control.setAppVisibility(
        signed.account,
        app,
        given.visibility as Visibility,
        others,
      );
      return set.ok ? ok(set.app) : apiError(400, set.code, set.message);
    }
    if (parts.length === 3 && request.method === "POST" && parts[2] === "share") {
      const set = await control.rotateShare(signed.account, app, others);
      return set.ok ? ok(set.app) : apiError(400, set.code, set.message);
    }
    return apiError(404, "SF7001", "Nothing here.");
  }
  if (parts[0] === "developer" && parts.length === 1) {
    if (request.method === "POST") {
      const given = (body() ?? {}) as Record<string, unknown>;
      const joined = await control.joinDeveloperProgram(
        signed.account,
        signed.handle,
        typeof given.name === "string" ? given.name : "",
      );
      if (!joined.ok) return apiError(400, "SF7001", joined.message);
      return ok({ joined: true, developer: joined.developer });
    }
    const developer = await control.developerOf(signed.account);
    return ok({
      joined: developer !== null,
      developer,
      partner: developer === null ? null : await control.partnerOf(signed.account),
    });
  }
  if (parts[0] !== "submissions") return apiError(404, "SF7001", "Nothing here.");

  if (parts.length === 1) {
    if (request.method === "GET")
      return ok({
        submissions: (await control.submissionsOf(signed.account, others)).map(publicSubmission),
      });
    if (request.method !== "POST") return apiError(405, "SF7001", "GET or POST.");
    const given = (body() ?? {}) as Record<string, unknown>;
    const app = typeof given.app === "string" ? given.app : "";
    const files = sourceFiles(given.files);
    if (typeof files === "string")
      return files === "source_too_large"
        ? apiError(413, "SF7011", "The source is larger than a submission allows (200 MB).")
        : apiError(400, "SF7001", `The submission is malformed: ${files}.`);
    const opened = await control.publish({
      account: signed.account,
      handle: signed.handle,
      app,
      files,
      note: typeof given.note === "string" ? given.note : "",
      seal: { ...sealed.proof, publicKey: sealed.publicKey },
      body: sealed.raw,
      others,
    });
    if (!opened.ok)
      return apiError(opened.code === "SF7009" ? 503 : 403, opened.code, opened.message);
    return ok(publicSubmission(opened.submission), 201);
  }

  const id = parts[1] ?? "";
  if (!SUBMISSION_ID.test(id)) return apiError(404, "SF7001", "There is no such submission.");
  if (parts.length === 2 && request.method === "GET") {
    const found = await control.submission(signed.account, id, others);
    return found === null
      ? apiError(404, "SF7001", "There is no such submission.")
      : ok(publicSubmission(found));
  }
  if (parts.length === 3 && request.method === "POST" && parts[2] === "start") {
    const started = await control.startSubmission(signed.account, id, others);
    if (!started.ok)
      return apiError(
        started.code === "SF7003" ? 409 : 404,
        started.code,
        started.message,
        started.missing === undefined ? {} : { missing: started.missing },
      );
    return ok(publicSubmission(started.submission));
  }
  if (parts.length === 3 && request.method === "POST" && parts[2] === "seal") {
    const found = await control.submission(signed.account, id, others);
    if (found === null) return apiError(404, "SF7001", "There is no such submission.");
    const { device } = sealed.proof;
    const entry = await publisherEntry(body(), device, sealed.accounts, await ownerOf(found.app));
    if (entry instanceof Response) return entry;
    const done = await control.sealSubmission(signed.account, id, entry, others);
    if (!done.ok) return apiError(409, done.code, done.message);
    return ok(publicSubmission(done.submission));
  }
  if (parts.length === 3 && request.method === "POST" && parts[2] === "withdraw") {
    const withdrawn = await control.withdrawSubmission(signed.account, id, others);
    if (!withdrawn.ok) return apiError(409, "SF7001", withdrawn.message);
    return ok(publicSubmission(withdrawn.submission));
  }
  return apiError(404, "SF7001", "Nothing here.");
}

/** `POST /v1/seal`, from a workstation (device-signed) or a CI job (a service key). */
export async function sealBundleCall(
  request: Request,
  body: () => unknown,
  signed: { account: string; handle: string; others?: Owned[] },
  control: DurableObjectStub<ControlObject>,
  via: "workstation" | "service-key",
  /** The certificate the developer's own seal goes with; a CI job's service key has none. */
  certificate?: (app: string) => Promise<string | null>,
): Promise<Response> {
  if (request.method !== "POST") return apiError(405, "SF7001", "POST {app, bundle, analysis}.");
  const given = (body() ?? {}) as Record<string, unknown>;
  const a = (given.analysis ?? {}) as Record<string, unknown>;
  if (
    typeof given.app !== "string" ||
    typeof given.bundle !== "string" ||
    !DIGEST.test(given.bundle) ||
    typeof a.analyzer !== "string" ||
    typeof a.errors !== "number" ||
    typeof a.warnings !== "number" ||
    typeof a.bundle !== "string"
  )
    return apiError(400, "SF7001", "seal needs app, bundle and analysis.");
  const done = await control.sealBundle({
    account: signed.account,
    handle: signed.handle,
    ...(signed.others === undefined ? {} : { others: signed.others }),
    app: given.app,
    bundle: given.bundle,
    via,
    analysis: {
      analyzer: a.analyzer.slice(0, 40),
      errors: a.errors,
      warnings: a.warnings,
      bundle: a.bundle,
    },
  });
  if (!done.ok)
    return apiError(
      done.code === "SF7003" ? 409 : done.code === "SF7012" ? 503 : 403,
      done.code,
      done.message,
    );
  const rawBytes = (await certificate?.(given.app)) ?? null;
  return ok(rawBytes === null ? done : { ...done, certificate: rawBytes });
}
