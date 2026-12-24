/**
 * Proves the image of the Builds service before it is deployed: makes an app with the
 * `stackforge` beside builder/Dockerfile (scripts/builder-context.ts put it there), builds the
 * image, starts one container and has it build the app, as Forgeron Cloud would. Docker must run.
 *
 *   bun scripts/smoke-builder.ts [arguments for `docker run`...]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const context = join(dirname(fileURLToPath(import.meta.url)), "..", "builder");
const IMAGE = "forgeron-builder:smoke";
const NAME = `forgeron-builder-smoke-${process.pid}`;
const AT = "http://127.0.0.1:18080";
const work = mkdtempSync(join(tmpdir(), "sf-smoke-builder-"));

const run = (program: string, args: string[], cwd = work) => {
  const done = spawnSync(program, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, STACKFORGE_HOME: join(work, "home") },
  });
  if (done.status !== 0)
    throw new Error(`${program} ${args[0]} failed:\n${done.stdout}\n${done.stderr}`);
  return done.stdout;
};

/** The builder's answer, once its server listens. */
async function contracts(): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const answer = await fetch(`${AT}/contracts`).catch(() => null);
    if (answer?.ok) return (await answer.text()).trim();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The builder does not answer.");
}

try {
  run(join(context, "stackforge"), ["create", "smoke", "--owner", "me"]);
  run("tar", ["-czf", "source.tgz", "--exclude=node_modules", "-C", "smoke", "."]);
  run("docker", ["build", "--tag", IMAGE, context]);
  run("docker", [
    ...["run", "--detach", "--rm", "--name", NAME, "--publish", "127.0.0.1:18080:8080"],
    ...process.argv.slice(2),
    IMAGE,
  ]);
  const mine = readFileSync(join(context, "contracts.sha256"), "utf8").trim();
  const theirs = await contracts();
  if (theirs !== mine) throw new Error(`The builder has contracts ${theirs}, not ${mine}.`);
  const built = await fetch(`${AT}/build`, {
    method: "POST",
    body: readFileSync(join(work, "source.tgz")),
  });
  const events = await built.text();
  const bundle = await fetch(`${AT}/bundle`);
  if (!bundle.ok) throw new Error(`The builder made no bundle:\n${events}`);
  const size = (await bundle.arrayBuffer()).byteLength;
  console.log(`The builder built an app of \`stackforge create\`: ${size} bytes.`);
} finally {
  spawnSync("docker", ["stop", NAME]);
  rmSync(work, { recursive: true, force: true });
}
