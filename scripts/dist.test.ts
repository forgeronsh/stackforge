import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { TARGETS, archiveName, formula, platformPackage, writeNpmPackages } from "./dist.ts";

const root = join(import.meta.dirname, "..");

function fakeBins(): string {
  const bins = mkdtempSync(join(tmpdir(), "sf-dist-"));
  for (const t of TARGETS) {
    mkdirSync(join(bins, t.platform), { recursive: true });
    writeFileSync(join(bins, t.platform, "stackforge"), `binary for ${t.platform}`);
  }
  return bins;
}

test("one package per platform, then the wrapper that depends on them all", () => {
  const out = mkdtempSync(join(tmpdir(), "sf-npm-"));
  const folders = writeNpmPackages({
    version: "1.2.3",
    scope: "@acme",
    bins: fakeBins(),
    out,
    root,
  });
  expect(folders.map((f) => f.slice(out.length + 1))).toEqual([
    "cli-linux-x64",
    "cli-linux-arm64",
    "cli-darwin-x64",
    "cli-darwin-arm64",
    "stackforge",
  ]);
  const linux = JSON.parse(readFileSync(join(out, "cli-linux-arm64", "package.json"), "utf8"));
  expect(linux).toMatchObject({
    name: "@acme/cli-linux-arm64",
    version: "1.2.3",
    os: ["linux"],
    cpu: ["arm64"],
  });
  expect(readFileSync(join(out, "cli-linux-arm64", "bin", "stackforge"), "utf8")).toBe(
    "binary for linux-arm64",
  );
  expect(statSync(join(out, "cli-linux-arm64", "bin", "stackforge")).mode & 0o111).not.toBe(0);
  const wrapper = JSON.parse(readFileSync(join(out, "stackforge", "package.json"), "utf8"));
  expect(wrapper.name).toBe("@acme/stackforge");
  expect(wrapper.bin).toEqual({ stackforge: "bin/stackforge.js" });
  expect(wrapper.optionalDependencies).toEqual(
    Object.fromEntries(TARGETS.map((t) => [platformPackage("@acme", t.platform), "1.2.3"])),
  );
  expect(wrapper.scripts).toBeUndefined();
  expect(readFileSync(join(out, "stackforge", "README.md"), "utf8")).toContain(
    "npm install --global @acme/stackforge",
  );
});

test("the wrapper names each platform as Node does", () => {
  // bin/stackforge.js looks for cli-${process.platform}-${process.arch}.
  for (const t of TARGETS) expect(t.platform).toBe(`${t.os}-${t.cpu}`);
});

test("the wrapper explains a missing platform package and exits 1", () => {
  const out = mkdtempSync(join(tmpdir(), "sf-npm-"));
  writeNpmPackages({ version: "1.2.3", scope: "@acme", bins: fakeBins(), out, root });
  const run = spawnSync("node", [join(out, "stackforge", "bin", "stackforge.js"), "--version"], {
    encoding: "utf8",
  });
  expect(run.status).toBe(1);
  const stderr = run.stderr;
  expect(stderr).toContain("no binary for");
  expect(stderr).toContain("--omit=optional");
});

test("a scope is checked", () => {
  expect(() =>
    writeNpmPackages({ version: "1.0.0", scope: "acme", bins: "", out: "", root }),
  ).toThrow(/scope/);
});

test("the formula points at each archive of the release with its sha256", () => {
  const sums = {
    "linux-x64": "a1",
    "linux-arm64": "b2",
    "darwin-x64": "c3",
    "darwin-arm64": "d4",
  } as const;
  const rb = formula("1.2.3", sums);
  expect(rb).toContain('version "1.2.3"');
  for (const [platform, sum] of Object.entries(sums)) {
    expect(rb).toContain(
      `url "https://github.com/forgeronsh/stackforge/releases/download/v1.2.3/${archiveName(platform)}"\n      sha256 "${sum}"`,
    );
  }
  expect(rb).toContain('bin.install "stackforge"');
});

test("install.sh installs the archive of this system, and refuses a wrong sha256", () => {
  const script = join(root, "scripts", "install.sh");
  const os = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const archive = archiveName(`${os}-${arch}`);
  const work = mkdtempSync(join(tmpdir(), "sf-install-"));
  const mirror = join(work, "mirror");
  mkdirSync(join(work, "src"));
  mkdirSync(mirror);
  writeFileSync(join(work, "src", "stackforge"), '#!/bin/sh\necho "stackforge 9.9.9"\n', {
    mode: 0o755,
  });
  execFileSync("tar", ["-C", join(work, "src"), "-czf", join(mirror, archive), "stackforge"]);
  const sum = createHash("sha256")
    .update(readFileSync(join(mirror, archive)))
    .digest("hex");
  writeFileSync(join(mirror, `${archive}.sha256`), `${sum}  ${archive}\n`);
  const run = (into: string) =>
    execFileSync("sh", [script], {
      env: {
        ...process.env,
        STACKFORGE_DOWNLOAD_URL: `file://${mirror}`,
        STACKFORGE_INSTALL: into,
      },
      stdio: "pipe",
    }).toString();
  expect(run(join(work, "ok"))).toContain("Installed stackforge 9.9.9");
  expect(existsSync(join(work, "ok", "bin", "stackforge"))).toBe(true);
  writeFileSync(join(mirror, `${archive}.sha256`), `0000  ${archive}\n`);
  expect(() => run(join(work, "bad"))).toThrow(/does not match its sha256/);
  expect(existsSync(join(work, "bad", "bin", "stackforge"))).toBe(false);
});
