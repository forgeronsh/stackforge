import { canonicalDigest } from "../canonical.ts";
import type { DeployRequest, DeployState } from "./schema.ts";

// Rules of C7 that a JSON Schema cannot hold: the CLI checks them before sending, Forgeron Cloud
// again on receipt (SF7001).

/** The most a source deploy may weigh, every file together. */
export const MAX_SOURCE_BYTES = 200 * 1024 * 1024;

export type DeployRequestProblem =
  | "files_not_sorted"
  | "duplicate_file"
  | "lockfile_not_listed"
  | "source_too_large";

export function deployRequestProblems(request: DeployRequest): DeployRequestProblem[] {
  const problems = new Set<DeployRequestProblem>();
  if (request.from.kind === "source") {
    const { files, lockfile } = request.from;
    let total = 0;
    for (let i = 0; i < files.length; i++) {
      total += files[i]!.size;
      if (i === 0) continue;
      const previous = files[i - 1]!.path;
      if (previous === files[i]!.path) problems.add("duplicate_file");
      else if (previous > files[i]!.path) problems.add("files_not_sorted");
    }
    if (!files.some((f) => f.path === lockfile)) problems.add("lockfile_not_listed");
    if (total > MAX_SOURCE_BYTES) problems.add("source_too_large");
  }
  return [...problems];
}

/** Where a deploy may go from each state. live, failed, cancelled and superseded are final. */
export const DEPLOY_TRANSITIONS: Record<DeployState, readonly DeployState[]> = {
  uploading: ["queued", "failed", "cancelled"],
  /** `waiting-seal`: a bundle built on the workstation has nothing to build here. */
  queued: ["building", "waiting-seal", "installing", "failed", "cancelled", "superseded"],
  building: ["waiting-seal", "installing", "failed", "cancelled"],
  "waiting-seal": ["waiting-confirmation", "waiting-approval", "installing", "failed", "cancelled"],
  "waiting-confirmation": ["waiting-approval", "installing", "failed", "cancelled"],
  "waiting-approval": ["installing", "failed", "cancelled", "superseded"],
  installing: ["live", "failed"],
  live: ["superseded"],
  failed: [],
  cancelled: [],
  superseded: [],
};

export function canMove(from: DeployState, to: DeployState): boolean {
  return DEPLOY_TRANSITIONS[from].includes(to);
}

/** A migration of a bundle: its file name under `migrations/` and its digest in bundle.json. */
export interface MigrationRef {
  name: string;
  digest: string;
}

/**
 * The `migrations` digest of an install package: the canonical JSON digest of the list
 * `[{ name, digest }]`, in order. The server (sf-install) computes the same from the bundle and
 * refuses a package that announces another schema.
 */
export function migrationsDigest(migrations: readonly MigrationRef[]): Promise<string> {
  return canonicalDigest(migrations.map(({ name, digest }) => ({ name, digest })));
}

/** The migrations of a bundle, from its bundle.json `files`, in path order. */
export function bundleMigrations(
  files: readonly { path: string; digest: string }[],
): MigrationRef[] {
  return files
    .filter((f) => f.path.startsWith("migrations/"))
    .map((f) => ({ name: f.path.slice("migrations/".length), digest: f.digest }));
}
