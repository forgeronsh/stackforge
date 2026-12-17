import { canonicalDigest, sha256 } from "../canonical.ts";
import { BUNDLE_INDEX, BUNDLE_SIGNATURE, type Bundle } from "./schema.ts";

// Checks a bundle's files against bundle.json. Pure: the caller reads the folder or the archive
// and hands over every entry, so the same code runs in the CLI, the runtime and Forgeron Cloud.

export type BundleProblem =
  | { code: "files_not_sorted"; path: string }
  | { code: "duplicate_file"; path: string }
  | { code: "missing_manifest"; path: string }
  | { code: "entry_not_listed"; path: string }
  | { code: "entry_outside_folder"; path: string }
  | { code: "bad_migration_name"; path: string }
  | { code: "missing_file"; path: string }
  | { code: "unlisted_file"; path: string }
  | { code: "size_mismatch"; path: string }
  | { code: "digest_mismatch"; path: string };

const MIGRATION = /^migrations\/[0-9]{14}_[a-z0-9_]+\.sql$/;

/** Rules of bundle.json alone, beyond its JSON Schema. */
export function bundleIndexProblems(bundle: Bundle): BundleProblem[] {
  const problems: BundleProblem[] = [];
  const listed = new Set<string>();
  let previous = "";
  for (const file of bundle.files) {
    if (listed.has(file.path)) problems.push({ code: "duplicate_file", path: file.path });
    else if (file.path < previous) problems.push({ code: "files_not_sorted", path: file.path });
    listed.add(file.path);
    previous = file.path;
    if (file.path.startsWith("migrations/") && !MIGRATION.test(file.path)) {
      problems.push({ code: "bad_migration_name", path: file.path });
    }
  }
  if (bundle.kind === "app") {
    if (!listed.has("manifest.json"))
      problems.push({ code: "missing_manifest", path: "manifest.json" });
    const entry = bundle.entry.worker;
    if (!entry.startsWith("worker/")) problems.push({ code: "entry_outside_folder", path: entry });
    if (!listed.has(entry)) problems.push({ code: "entry_not_listed", path: entry });
  } else {
    const path = bundle.config.path;
    if (!path.startsWith("config/")) problems.push({ code: "entry_outside_folder", path });
    if (!listed.has(path)) problems.push({ code: "entry_not_listed", path });
  }
  return problems;
}

/**
 * Every file of the bundle against bundle.json: each listed file present with its size and
 * digest, and nothing else but bundle.json and signature.json (an unlisted file is refused,
 * the hole of JAR signing that APK v2 closed).
 */
export async function bundleContentProblems(
  bundle: Bundle,
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
): Promise<BundleProblem[]> {
  const problems = bundleIndexProblems(bundle);
  const listed = new Set(bundle.files.map((f) => f.path));
  for (const file of bundle.files) {
    const bytes = files.get(file.path);
    if (bytes === undefined) {
      problems.push({ code: "missing_file", path: file.path });
      continue;
    }
    if (bytes.byteLength !== file.size) problems.push({ code: "size_mismatch", path: file.path });
    if ((await sha256(bytes)) !== file.digest)
      problems.push({ code: "digest_mismatch", path: file.path });
  }
  for (const path of [...files.keys()].sort()) {
    if (path === BUNDLE_INDEX || path === BUNDLE_SIGNATURE) continue;
    if (!listed.has(path)) problems.push({ code: "unlisted_file", path });
  }
  return problems;
}

/** What gets signed: the digest of bundle.json in canonical form (RFC 8785). */
export function bundleDigest(bundle: Bundle): Promise<string> {
  return canonicalDigest(bundle);
}
