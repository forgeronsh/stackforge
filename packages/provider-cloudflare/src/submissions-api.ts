/**
 * The Developer Program's calls of the CLI, under `/v1/` of the console's address, each signed
 * by the developer's device like the deploy API (`deploy-api.ts` checks the signature first):
 *
 *   GET  /v1/developer                       the account's place in the Developer Program
 *   POST /v1/developer                       joins it, under the publisher's `name`
 *   POST /v1/submissions                     a submission of an app from its source files;
 *                                            the files Forgeron Cloud lacks come back in
 *                                            `missing`, sent with `PUT /v1/blobs/{digest}`
 *   GET  /v1/submissions                     the account's submissions, newest first
 *   POST /v1/submissions/{id}/start          build it once every file is there
 *   GET  /v1/submissions/{id}                where it is
 *   POST /v1/submissions/{id}/withdraw       withdrawn before its review ends (T-900)
 */
import type { ControlObject } from "./control.ts";
import type { SourceFile, Submission } from "./developer.ts";
import { apiError } from "./deploy-api.ts";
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
    app: s.app,
    version: s.version,
    state: s.state,
    publisher: s.publisher,
    note: s.note,
    missing: s.state === "uploading" ? s.missing : [],
    digest: s.digest,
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
): Promise<Response> {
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
    return ok({ joined: developer !== null, developer });
  }
  if (parts[0] !== "submissions") return apiError(404, "SF7001", "Nothing here.");

  if (parts.length === 1) {
    if (request.method === "GET")
      return ok({
        submissions: (await control.submissionsOf(signed.account)).map(publicSubmission),
      });
    if (request.method !== "POST") return apiError(405, "SF7001", "GET or POST.");
    const given = (body() ?? {}) as Record<string, unknown>;
    const app = typeof given.app === "string" ? given.app : "";
    const files = sourceFiles(given.files);
    if (typeof files === "string")
      return files === "source_too_large"
        ? apiError(413, "SF7011", "The source is larger than a submission allows (200 MB).")
        : apiError(400, "SF7001", `The submission is malformed: ${files}.`);
    const opened = await control.submit({
      account: signed.account,
      handle: signed.handle,
      app,
      files,
      note: typeof given.note === "string" ? given.note : "",
    });
    if (!opened.ok)
      return apiError(opened.code === "SF7009" ? 503 : 403, opened.code, opened.message);
    return ok(publicSubmission(opened.submission), 201);
  }

  const id = parts[1] ?? "";
  if (!SUBMISSION_ID.test(id)) return apiError(404, "SF7001", "There is no such submission.");
  if (parts.length === 2 && request.method === "GET") {
    const found = await control.submission(signed.account, id);
    return found === null
      ? apiError(404, "SF7001", "There is no such submission.")
      : ok(publicSubmission(found));
  }
  if (parts.length === 3 && request.method === "POST" && parts[2] === "start") {
    const started = await control.startSubmission(signed.account, id);
    if (!started.ok)
      return apiError(
        started.code === "SF7003" ? 409 : 404,
        started.code,
        started.message,
        started.missing === undefined ? {} : { missing: started.missing },
      );
    return ok(publicSubmission(started.submission));
  }
  if (parts.length === 3 && request.method === "POST" && parts[2] === "withdraw") {
    const withdrawn = await control.withdrawSubmission(signed.account, id);
    if (!withdrawn.ok) return apiError(409, "SF7001", withdrawn.message);
    return ok(publicSubmission(withdrawn.submission));
  }
  return apiError(404, "SF7001", "Nothing here.");
}
