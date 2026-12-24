/**
 * A build of Forgeron Cloud, outside the Durable Object that keeps it: how the builder's
 * container is driven, and what the Builds service checks in the bundle that comes out before it
 * writes the release statement the Seal Worker will sign.
 */
import {
  BUNDLE_INDEX,
  BUNDLE_SIGNATURE,
  BundleSchema,
  IN_TOTO_STATEMENT_TYPE,
  RELEASE_PREDICATE_TYPE,
  bundleContentProblems,
  bundleDigest,
  type ReleaseStatement,
} from "@stackforge/contracts/bundle";
import { ManifestSchema, permissionsDigest } from "@stackforge/contracts/manifest";

import { readZip } from "./zip.ts";

const HANDLE = /^[a-z][a-z0-9-]{0,38}$/;
const APP_ID = /^([a-z][a-z0-9-]{0,38})\.[a-z][a-z0-9-]*$/;

/** How long a development release installs, in days (C9). */
export const DEVELOPMENT_DAYS = 7;

/** What a build is asked for, by the account service once it checked who asks. */
export interface BuildRequest {
  /** The app the source must build; the part before the dot is its owner's handle. */
  app: string;
  owner: { kind: "person" | "organization"; handle: string };
  /** `catalog`: a version for the Marketplace, sealed for no organization in particular. */
  distribution: "internal" | "development" | "catalog";
  /** The organization the release is for, when there is one. */
  signedFor?: string;
  /** The account that asked. */
  requestedBy: string;
}

/** Whether a request names an app its owner owns, with handles of the right form. */
export function requestProblem(request: BuildRequest): string | null {
  const app = APP_ID.exec(request.app);
  if (app === null) return "app is not an app id";
  if (!HANDLE.test(request.owner.handle)) return "owner.handle is not a handle";
  if (app[1] !== request.owner.handle) return "the app id does not start with the owner's handle";
  if (request.owner.kind !== "person" && request.owner.kind !== "organization")
    return "owner.kind is neither person nor organization";
  if (!["internal", "development", "catalog"].includes(request.distribution))
    return "distribution is neither internal, development nor catalog";
  if (request.distribution === "catalog" && request.signedFor !== undefined)
    return "a catalog version is sealed for no organization";
  if (request.signedFor !== undefined && !HANDLE.test(request.signedFor))
    return "signedFor is not a handle";
  if (request.requestedBy.length === 0 || request.requestedBy.length > 300)
    return "requestedBy is empty or too long";
  return null;
}

/** One line of what the builder reports. */
export type BuildEvent = Record<string, unknown>;

/** What runs a build: the builder's container, or a stand-in in the tests. */
export interface BuildRunner {
  /** Builds `source` (a gzipped tar); the bundle, or `null` when the build failed. */
  run(
    source: Uint8Array<ArrayBuffer>,
    report: (event: BuildEvent) => void,
  ): Promise<Uint8Array<ArrayBuffer> | null>;
}

export interface ContainerRunnerOptions {
  /** The npm registry, reached through the Worker: the container itself has no Internet. */
  registry?: Fetcher;
  /** The registry's host name, as the lockfile names it. */
  registryHost?: string;
  /**
   * Other hosts the lockfile may fetch from (a GitHub release's tarball), routed through the
   * same Worker, which decides what of them it lets through.
   */
  moreHosts?: string[];
  /** How long the builder's server may take to answer at all, in ms. */
  startMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The builder's container (`builder/`): started with no Internet, its registry calls routed
 * through the Worker, asked once to build, then destroyed whatever happened. A container builds
 * once; a new build is a new Durable Object, so a new VM.
 */
export function containerRunner(
  container: Container,
  options: ContainerRunnerOptions = {},
): BuildRunner {
  return {
    async run(source, report) {
      container.start({ enableInternet: false });
      try {
        if (options.registry !== undefined)
          for (const host of [
            options.registryHost ?? "registry.npmjs.org",
            ...(options.moreHosts ?? []),
          ])
            await container.interceptOutboundHttps(host, options.registry);
        const port = container.getTcpPort(8080);
        // Any answer means the server listens: before a build, GET /bundle is a 404.
        // A cold start pulls the image first: give it time.
        const deadline = Date.now() + (options.startMs ?? 120_000);
        for (;;) {
          try {
            await (await port.fetch("http://builder/bundle")).arrayBuffer();
            break;
          } catch (error) {
            if (Date.now() > deadline) {
              report({
                event: "builder",
                step: "start",
                status: "fail",
                detail: error instanceof Error ? error.message : String(error),
              });
              return null;
            }
            await sleep(250);
          }
        }
        const answer = await port.fetch("http://builder/build", { method: "POST", body: source });
        if (!answer.ok || answer.body === null) return null;
        let built = false;
        let rest = "";
        const line = (text: string) => {
          if (text.trim() === "") return;
          try {
            const event = JSON.parse(text) as BuildEvent;
            if (event.event === "builder" && event.step === "build") built = event.status === "ok";
            report(event);
          } catch {
            report({ event: "output", text: text.slice(0, 2000) });
          }
        };
        const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const lines = (rest + value).split("\n");
          rest = lines.pop() ?? "";
          for (const text of lines) line(text);
        }
        line(rest);
        if (!built) return null;
        const bundle = await port.fetch("http://builder/bundle");
        return bundle.ok ? new Uint8Array(await bundle.arrayBuffer()) : null;
      } finally {
        await container.destroy().catch(() => undefined);
      }
    },
  };
}

export type BuildFailure =
  /** The builder said the build failed. */
  | "build_failed"
  /** The bundle is not an archive we read. */
  | "bad_archive"
  /** bundle.json or manifest.json is wrong, or a file does not match bundle.json. */
  | "bad_bundle"
  /** The source builds another app than the one asked for. */
  | "other_app";

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  `sha256:${Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")}`;

/**
 * Checks a bundle the builder made and writes its release statement. The statement says what
 * this service saw: the bundle's digest, its manifest, the app and owner the account service
 * checked, and that the build worker made it. `at` is the build's end (RFC 3339).
 */
export async function inspectBundle(
  archive: Uint8Array<ArrayBuffer>,
  request: BuildRequest,
  build: { id: string; at: string },
  /** Who signs the release statement: the build worker by default. */
  signer: { identity: string; via: "workstation" | "ci" | "build-worker" | "service-key" } = {
    identity: `forgeron-build/${build.id}`,
    via: "build-worker",
  },
): Promise<
  | {
      ok: true;
      digest: string;
      statement: ReleaseStatement;
      files: Map<string, Uint8Array<ArrayBuffer>>;
    }
  | { ok: false; reason: BuildFailure; detail?: string }
> {
  const read = await readZip(archive);
  if (!read.ok) return { ok: false, reason: "bad_archive", detail: read.problem };
  const files = read.files;
  if (files.has(BUNDLE_SIGNATURE))
    return { ok: false, reason: "bad_bundle", detail: "the bundle is signed already" };
  const json = (path: string): unknown => {
    const bytes = files.get(path);
    if (bytes === undefined) return undefined;
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return undefined;
    }
  };
  const index = BundleSchema.safeParse(json(BUNDLE_INDEX));
  if (!index.success) return { ok: false, reason: "bad_bundle", detail: "bundle.json" };
  const bundle = index.data;
  if (bundle.kind !== "app")
    return { ok: false, reason: "bad_bundle", detail: "the bundle is not an app" };
  const problems = await bundleContentProblems(bundle, files);
  if (problems.length > 0)
    return {
      ok: false,
      reason: "bad_bundle",
      detail: problems.map((p) => `${p.code} ${p.path}`).join(", "),
    };
  const parsed = ManifestSchema.safeParse(json("manifest.json"));
  if (!parsed.success) return { ok: false, reason: "bad_bundle", detail: "manifest.json" };
  const manifest = parsed.data;
  if (
    bundle.id !== request.app ||
    manifest.app.id !== request.app ||
    manifest.app.version !== bundle.version
  )
    return {
      ok: false,
      reason: "other_app",
      detail: `${bundle.id} ${bundle.version}, asked for ${request.app}`,
    };
  const manifestBytes = files.get("manifest.json");
  if (manifestBytes === undefined) return { ok: false, reason: "bad_bundle" };
  const digest = await bundleDigest(bundle);
  const statement: ReleaseStatement = {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: [{ name: BUNDLE_INDEX, digest: { sha256: digest.slice("sha256:".length) } }],
    predicateType: RELEASE_PREDICATE_TYPE,
    predicate: {
      app: { id: request.app, version: bundle.version },
      distribution: request.distribution,
      owner: request.owner,
      ...(request.signedFor === undefined ? {} : { signedFor: request.signedFor }),
      signer,
      manifest: {
        digest: await sha256(manifestBytes),
        permissions: await permissionsDigest(manifest),
      },
      grants: [],
      ...(request.distribution === "development"
        ? {
            expiresAt: new Date(Date.parse(build.at) + DEVELOPMENT_DAYS * 86_400_000)
              .toISOString()
              .replace(/\.\d{3}Z$/, "Z"),
          }
        : {}),
      builtAt: build.at,
    },
  };
  return { ok: true, digest, statement, files };
}
