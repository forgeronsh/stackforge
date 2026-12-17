import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ManifestSchema } from "../manifest/index.ts";
import { FIXTURES, folderCases, jsonCases, readBundleFolder, readJson } from "../testing.ts";
import {
  BundleSchema,
  ReleaseStatementSchema,
  SignatureEnvelopeSchema,
  bundleContentProblems,
  bundleDigest,
  bundleIndexProblems,
} from "./index.ts";

const valid = folderCases("bundle/valid");

describe("bundle.json", () => {
  it("has the two reference bundles", () => {
    expect(valid).toEqual(["crm", "notes"]);
  });

  it.each(valid)("accepts the %s bundle, its files and its manifest", async (name) => {
    const dir = join(FIXTURES, "bundle/valid", name);
    const bundle = BundleSchema.parse(readJson(join(dir, "bundle.json")));
    expect(await bundleContentProblems(bundle, readBundleFolder(dir))).toEqual([]);
    expect(ManifestSchema.safeParse(readJson(join(dir, "manifest.json"))).success).toBe(true);
  });

  it.each(jsonCases("bundle/invalid"))("refuses %s", (_, value) => {
    expect(BundleSchema.safeParse(value).success).toBe(false);
  });

  const expected: Record<string, string> = {
    tampered: "digest_mismatch",
    "unlisted-file": "unlisted_file",
    "no-manifest": "missing_manifest",
    "unsorted-files": "files_not_sorted",
    "bad-migration-name": "bad_migration_name",
  };

  it("covers every folder of invalid-rules", () => {
    expect(folderCases("bundle/invalid-rules")).toEqual(Object.keys(expected).sort());
  });

  it.each(Object.entries(expected))("finds %s: %s", async (name, code) => {
    const dir = join(FIXTURES, "bundle/invalid-rules", name);
    const bundle = BundleSchema.parse(readJson(join(dir, "bundle.json")));
    const problems = await bundleContentProblems(bundle, readBundleFolder(dir));
    expect(problems.map((p) => p.code)).toContain(code);
  });

  it("detects one changed byte in any file", async () => {
    const dir = join(FIXTURES, "bundle/valid/crm");
    const bundle = BundleSchema.parse(readJson(join(dir, "bundle.json")));
    for (const path of bundle.files.map((f) => f.path)) {
      const files = readBundleFolder(dir);
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(path);
      const changed = new Uint8Array(bytes);
      changed[0] = (changed[0] ?? 0) ^ 1;
      files.set(path, changed);
      expect(await bundleContentProblems(bundle, files)).toEqual([
        { code: "digest_mismatch", path },
      ]);
    }
  });

  it("detects a missing file and a wrong size", async () => {
    const dir = join(FIXTURES, "bundle/valid/notes");
    const bundle = BundleSchema.parse(readJson(join(dir, "bundle.json")));
    const files = readBundleFolder(dir);
    files.delete("worker/app.js");
    files.set("assets/index.html", new Uint8Array([1, 2, 3]));
    const codes = (await bundleContentProblems(bundle, files)).map((p) => `${p.code} ${p.path}`);
    expect(codes).toEqual([
      "size_mismatch assets/index.html",
      "digest_mismatch assets/index.html",
      "missing_file worker/app.js",
    ]);
  });

  it("refuses an entry that is not listed", () => {
    const bundle = BundleSchema.parse(readJson(join(FIXTURES, "bundle/valid/notes/bundle.json")));
    if (bundle.kind !== "app") throw new Error("app");
    const problems = bundleIndexProblems({ ...bundle, entry: { worker: "worker/main.js" } });
    expect(problems).toEqual([{ code: "entry_not_listed", path: "worker/main.js" }]);
  });

  it("gives the same digest whatever the key order and spacing", async () => {
    const text = JSON.stringify(readJson(join(FIXTURES, "bundle/valid/crm/bundle.json")));
    const bundle = BundleSchema.parse(JSON.parse(text));
    const reordered = BundleSchema.parse(
      Object.fromEntries(Object.entries(JSON.parse(text) as object).reverse()),
    );
    expect(await bundleDigest(reordered)).toBe(await bundleDigest(bundle));
  });
});

describe("signature.json", () => {
  it.each(jsonCases("signature/valid"))("accepts %s", (_, value) => {
    expect(SignatureEnvelopeSchema.safeParse(value).success).toBe(true);
  });

  it.each(jsonCases("signature/invalid"))("refuses %s", (_, value) => {
    expect(SignatureEnvelopeSchema.safeParse(value).success).toBe(false);
  });

  it("signs the digest of the crm bundle.json, with a release statement inside", async () => {
    const dir = join(FIXTURES, "bundle/valid/crm");
    const bundle = BundleSchema.parse(readJson(join(dir, "bundle.json")));
    const envelope = SignatureEnvelopeSchema.parse(readJson(join(dir, "signature.json")));
    const digest = await bundleDigest(bundle);
    expect(envelope.subject).toBe(digest);
    const [entry] = envelope.signatures;
    if (entry === undefined) throw new Error("no signature");
    const payload = JSON.parse(Buffer.from(entry.dsseEnvelope.payload, "base64").toString("utf8"));
    const statement = ReleaseStatementSchema.parse(payload);
    expect(`sha256:${statement.subject[0]?.digest.sha256}`).toBe(digest);
    expect(statement).toEqual(readJson(join(FIXTURES, "release-statement/valid/crm.json")));
  });
});
