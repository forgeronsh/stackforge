import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

import {
  BUNDLE_FORMAT,
  BundleSchema,
  bundleContentProblems,
  bundleDigest,
  type AppBundle,
} from "@stackforge/contracts/bundle";
import { sha256 } from "@stackforge/contracts";
import type { Diagnostic } from "@stackforge/contracts/worker";

export interface BundleInfo {
  id: string;
  version: string;
  sdk: string;
  builder: string;
  sourceDateEpoch: number;
  lockfile: string;
  entry: string;
}

/** Every file under `dir`, as bundle paths (`/`-separated), sorted. */
export async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/**
 * Writes bundle.json for the files already in `dir`, then checks the folder the way a runtime
 * will (`bundleContentProblems`): a problem here is a bug of the worker, SF2003.
 */
export async function writeIndex(
  dir: string,
  info: BundleInfo,
): Promise<{ bundle: AppBundle; digest: string; bytes: number; diagnostics: Diagnostic[] }> {
  const contents = new Map<string, Uint8Array<ArrayBuffer>>();
  const files = [];
  let bytes = 0;
  for (const path of await listFiles(dir)) {
    const data = new Uint8Array(await readFile(join(dir, path)));
    contents.set(path, data);
    bytes += data.byteLength;
    files.push({ path, size: data.byteLength, digest: await sha256(data) });
  }
  const bundle: AppBundle = {
    format: BUNDLE_FORMAT,
    kind: "app",
    id: info.id,
    version: info.version,
    build: {
      sdk: info.sdk,
      builder: info.builder,
      sourceDateEpoch: info.sourceDateEpoch,
      lockfile: info.lockfile,
    },
    requires: { manifest: 4, "host-api": 1 },
    entry: { worker: info.entry },
    files,
  };
  const diagnostics: Diagnostic[] = [];
  const parsed = BundleSchema.safeParse(bundle);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 10)) {
      diagnostics.push({
        code: "SF2003",
        severity: "error",
        message: `bundle.json, at \`${issue.path.join(".")}\`: ${issue.message}`,
      });
    }
  } else {
    for (const problem of await bundleContentProblems(parsed.data, contents)) {
      diagnostics.push({
        code: "SF2003",
        severity: "error",
        message: `The bundle does not match bundle.json: ${problem.code} (${problem.path}).`,
      });
    }
  }
  const text = `${JSON.stringify(bundle, null, 2)}\n`;
  await writeFile(join(dir, "bundle.json"), text);
  bytes += Buffer.byteLength(text);
  return { bundle, digest: await bundleDigest(bundle), bytes, diagnostics };
}

/**
 * Puts the finished folder in place of `outDir` in one rename, so that a runtime reloading in
 * dev never reads half a bundle: the old folder is moved aside first, then removed.
 */
export async function swapInto(tmpDir: string, outDir: string): Promise<void> {
  await mkdir(dirname(outDir), { recursive: true });
  const old = `${outDir}.old-${process.pid}-${Date.now()}`;
  const exists = await stat(outDir).then(
    () => true,
    () => false,
  );
  if (exists) await rename(outDir, old);
  await rename(tmpDir, outDir);
  if (exists) await rm(old, { recursive: true, force: true });
}
