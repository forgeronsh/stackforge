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
  queued: ["building", "installing", "failed", "cancelled", "superseded"],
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
