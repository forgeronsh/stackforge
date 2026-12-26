/**
 * Releases a system app of Forgeron Cloud (catalog/hub, catalog/admin) to every Organization, or a base app (catalog/tasks, catalog/helpdesk, catalog/people, catalog/requests, catalog/crm) to the Marketplace:
 * makes a project that stands alone (the Stackforge packages it imports copied under `vendor/`,
 * since they are not published), locks its dependencies, sends its source to the operator API,
 * which has the Builds service build it and the Seal Worker seal it, then follows the build.
 * Run from this package's folder, with the platform's operator token:
 *
 *   SF_OPERATOR_TOKEN=… bun scripts/release-system-app.ts hub [--clearances clearances.json]
 *   SF_OPERATOR_TOKEN=… bun scripts/release-system-app.ts --reconcile
 *   bun scripts/release-system-app.ts hub --pack-only out.tgz      (makes the source, sends nothing)
 *
 * `--domain` picks another deployment than forgeron.sh.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const domain = option("--domain") ?? "forgeron.sh";
const api = `https://console.${domain}/v1/operator`;
const token = process.env.SF_OPERATOR_TOKEN ?? "";

type Manifest = {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
};

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Manifest;

/** The folder of packages/ that holds the workspace package `name`. */
function folderOf(name: string): string {
  for (const folder of readdirSync(join(repo, "packages"))) {
    try {
      if (readJson(join(repo, "packages", folder, "package.json")).name === name) return folder;
    } catch {
      // not a package
    }
  }
  throw new Error(`No workspace package is named ${name}`);
}

/** `workspace:*` dependencies as `file:` ones, `prefix` before each package's folder. */
function rewrite(deps: Record<string, string> | undefined, prefix: string, found: Set<string>) {
  if (deps === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(deps).map(([name, spec]) => {
      if (!spec.startsWith("workspace:")) return [name, spec];
      const folder = folderOf(name);
      found.add(folder);
      return [name, `file:${prefix}${folder}`];
    }),
  );
}

const run = (program: string, argv: string[], cwd: string) => {
  const done = spawnSync(program, argv, { cwd, stdio: "inherit" });
  if (done.status !== 0) throw new Error(`${program} ${argv.join(" ")} failed in ${cwd}`);
};

/** The app's project made to stand alone, as a gzipped tar without node_modules. */
export function pack(app: string): Uint8Array {
  const from = join(repo, "catalog", app);
  const dir = mkdtempSync(join(tmpdir(), `sf-system-${app}-`));
  const project = join(dir, app);
  // Its tests come with it: the Static Analyser refuses an action without one.
  cpSync(from, project, { recursive: true, filter: (src) => !src.includes("node_modules") });
  const vendored = new Set<string>();
  const root = readJson(join(project, "package.json"));
  root.dependencies = rewrite(root.dependencies, "./vendor/", vendored);
  root.devDependencies = rewrite(root.devDependencies, "./vendor/", vendored);
  delete root.scripts;
  // The UI kit's own packages come from GitHub releases, as in the repository's root.
  root.overrides = readJson(join(repo, "package.json")).overrides as Record<string, string>;
  writeFileSync(join(project, "package.json"), `${JSON.stringify(root, null, 2)}\n`);
  const done = new Set<string>();
  while (done.size < vendored.size) {
    for (const folder of [...vendored]) {
      if (done.has(folder)) continue;
      done.add(folder);
      const to = join(project, "vendor", folder);
      cpSync(join(repo, "packages", folder), to, {
        recursive: true,
        filter: (src) => !src.includes("node_modules") && !src.endsWith(".test.ts"),
      });
      const manifest = readJson(join(to, "package.json"));
      manifest.dependencies = rewrite(manifest.dependencies, "../", vendored);
      delete manifest.devDependencies;
      delete manifest.scripts;
      writeFileSync(join(to, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    }
  }
  run("bun", ["install", "--ignore-scripts", "--no-progress"], project);
  const archive = join(dir, "source.tgz");
  run(
    "tar",
    [
      "-czf",
      archive,
      "--exclude=./node_modules",
      "--exclude=./vendor/*/node_modules",
      "-C",
      project,
      ".",
    ],
    dir,
  );
  const bytes = readFileSync(archive);
  rmSync(dir, { recursive: true, force: true });
  return bytes;
}

async function call(path: string, body: unknown): Promise<Record<string, unknown>> {
  const answer = await fetch(`${api}/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${path}: ${answer.status} ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

if (import.meta.main) {
  if (args.includes("--reconcile")) {
    console.log(JSON.stringify(await call("reconcile", {}), null, 2));
    process.exit(0);
  }
  const app = args[0];
  if (app === undefined || app.startsWith("--")) {
    console.error("Name the app: hub, admin, tasks, helpdesk, people or requests.");
    process.exit(2);
  }
  const source = pack(app);
  const packOnly = option("--pack-only");
  if (packOnly !== undefined) {
    writeFileSync(packOnly, source);
    console.log(`${packOnly}: ${source.length} bytes`);
    process.exit(0);
  }
  if (token === "") {
    console.error("Set SF_OPERATOR_TOKEN.");
    process.exit(2);
  }
  const clearancesFile = option("--clearances");
  const clearances =
    clearancesFile === undefined ? [] : JSON.parse(readFileSync(clearancesFile, "utf8"));
  const started = await call("system-apps/release", {
    app: `forgeron.${app}`,
    source: Buffer.from(source).toString("base64"),
    clearances,
  });
  if (started.ok !== true) throw new Error(`Not started: ${JSON.stringify(started)}`);
  const build = String(started.build);
  console.log(`build ${build} started (${source.length} bytes of source)`);
  let after = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const status = (await call("system-apps/status", { build, after })) as {
      release: {
        state: string;
        error: string | null;
        digest: string | null;
        version: string | null;
      };
      events: { seq: number; event: unknown }[];
    };
    for (const { seq, event } of status.events) {
      after = seq;
      console.log(JSON.stringify(event));
    }
    if (status.release.state === "released") {
      console.log(`released forgeron.${app} ${status.release.version} ${status.release.digest}`);
      break;
    }
    if (status.release.state === "failed") {
      console.error(`failed: ${status.release.error}`);
      process.exit(1);
    }
  }
}
