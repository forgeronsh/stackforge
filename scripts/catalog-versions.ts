/**
 * A system app (Hub, Administration, Tasks, Helpdesk, CRM, Knowledge) is released from its folder: the release refuses a
 * version that is not newer than the live one (SF7009), so a change to its code that leaves
 * `package.json` at the same version is never published, and the Organizations keep the old app.
 * This fails when such a change comes without a new version.
 *
 *   bun scripts/catalog-versions.ts <base ref>     (CI gives the pull request's base, HEAD^1)
 *
 * Without a base ref (and outside a pull request) it checks nothing: a push to main is not a
 * change to compare.
 */
import { spawnSync } from "node:child_process";

const APPS = ["hub", "admin", "tasks", "helpdesk", "people", "crm", "knowledge"] as const;
/** What is not the app's code: its tests and documentation never reach a release. */
const NOT_CODE = /(\.test\.tsx?|\.md)$/;

const base = process.argv[2] ?? (process.env.GITHUB_EVENT_NAME === "pull_request" ? "HEAD^1" : "");
if (base === "") {
  console.log("catalog-versions: no base to compare with, nothing checked");
  process.exit(0);
}

const git = (...args: string[]): string => {
  const run = spawnSync("git", args, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout;
};

const versionAt = (ref: string, app: string): string | undefined => {
  const run = spawnSync("git", ["show", `${ref}:catalog/${app}/package.json`], {
    encoding: "utf8",
  });
  return run.status === 0 ? (JSON.parse(run.stdout) as { version?: string }).version : undefined;
};

const changed = git("diff", "--name-only", base, "HEAD").split("\n").filter(Boolean);
const failures: string[] = [];
for (const app of APPS) {
  const code = changed.filter((f) => f.startsWith(`catalog/${app}/`) && !NOT_CODE.test(f));
  if (code.length === 0) continue;
  const before = versionAt(base, app);
  const after = versionAt("HEAD", app);
  if (before !== undefined && before === after) {
    failures.push(
      `catalog/${app} changed (${code.length} file${code.length === 1 ? "" : "s"}, e.g. ${code[0]}) but its version is still ${after}: raise "version" in catalog/${app}/package.json, or the release is refused and Organizations keep the old app.`,
    );
  }
}
if (failures.length > 0) {
  for (const f of failures) console.error(`catalog-versions: ${f}`);
  process.exit(1);
}
console.log("catalog-versions: every changed system app has a new version");
