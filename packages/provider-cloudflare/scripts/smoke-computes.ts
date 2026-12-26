/**
 * Proves the box of `compute()`, two ways:
 *
 *   bun scripts/smoke-computes.ts image [arguments for `docker run`...]
 *     builds the image (Docker must run), starts one container and gives it a small script, before
 *     anything is deployed;
 *   SF_OPERATOR_TOKEN=... bun scripts/smoke-computes.ts production [--console-domain forgeron.sh]
 *     has the platform run the same script in a real box of each size. It costs about a minute of each.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SMOKE_FILE, SMOKE_SCRIPT, SMOKE_TOTAL } from "../src/compute-smoke-script.ts";

const [way, ...more] = process.argv.slice(2);

async function image(): Promise<void> {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const context = join(root, "crates/sf-compute/python");
  const tag = "forgeron-compute:smoke";
  const name = `forgeron-compute-smoke-${process.pid}`;
  const at = "http://127.0.0.1:18081";
  const docker = (...args: string[]) => {
    const done = spawnSync("docker", args, { encoding: "utf8" });
    if (done.status !== 0) throw new Error(`docker ${args[0]} failed:\n${done.stderr}`);
  };
  const ask = async (path: string, init?: RequestInit) => {
    const answer = await fetch(`${at}${path}`, init);
    if (!answer.ok) throw new Error(`The box answered ${answer.status} to ${path}.`);
    return answer;
  };
  const until = async (what: string, ready: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await ready()) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`The box ${what}.`);
  };
  try {
    docker("build", "--tag", tag, "--file", join(context, "cloud.Dockerfile"), context);
    docker(
      ...["run", "--detach", "--rm", "--name", name, "--publish", "127.0.0.1:18081:8080"],
      ...more,
      tag,
    );
    await until("does not start", () =>
      fetch(`${at}/status`).then(
        (answer) => answer.ok,
        () => false,
      ),
    );
    await ask("/script", { method: "PUT", body: SMOKE_SCRIPT });
    await ask("/files/in.csv", { method: "PUT", body: SMOKE_FILE });
    await ask("/run?seconds=60", { method: "POST" });
    let end: { state?: string } = {};
    await until("does not finish", async () => {
      end = (await (await ask("/status")).json()) as typeof end;
      return end.state !== "running";
    });
    if (end.state !== "done") throw new Error(`The script failed: ${JSON.stringify(end)}`);
    const { total } = (await (await ask("/files/output.json")).json()) as { total: number };
    if (total !== SMOKE_TOTAL) throw new Error(`The script answered ${total}.`);
    const { byteLength } = await (await ask("/files/out.xlsx")).arrayBuffer();
    console.log(`The box ran the script: a workbook of ${byteLength} bytes.`);
  } finally {
    spawnSync("docker", ["stop", "--time", "1", name]);
  }
}

async function production(): Promise<void> {
  const token = process.env.SF_OPERATOR_TOKEN ?? "";
  if (token === "") throw new Error("SF_OPERATOR_TOKEN is not set.");
  const domain = more[0] === "--console-domain" ? more[1] : "forgeron.sh";
  for (const size of ["small", "medium", "large"]) {
    const answer = await fetch(`https://console.${domain}/v1/operator/smoke-compute`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ size }),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${size}: ${answer.status} ${text.slice(0, 500)}`);
    const { ok, bound, message, seconds } = JSON.parse(text) as Record<string, unknown>;
    if (bound === false) {
      console.log("::warning::The platform has no binding to the boxes yet: nothing was tried.");
      return;
    }
    if (ok !== true) throw new Error(`${size}: ${String(message)}`);
    console.log(`${size}: the script ran, and its box was up for ${String(seconds)} seconds.`);
  }
}

if (way === "image") await image();
else if (way === "production") await production();
else throw new Error("Say `image` or `production`.");
