/**
 * The builder's server, the only process of its container: `POST /build` takes the source as a
 * gzipped tar and answers with the build's events, one JSON object per line; `GET /bundle` then
 * gives the bundle. A container builds once: Forgeron Cloud starts a new one for every build.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

import { BUNDLE, build, type Layout, type Run } from "./steps.ts";

/** The folder it works in, its home too: `/work` in the image, another in the tests. */
const root = process.env.STACKFORGE_BUILDER_ROOT ?? "/work";

const layout: Layout = {
  source: `${root}/src`,
  out: `${root}/out`,
  archive: `${root}/source.tgz`,
  bun: process.env.STACKFORGE_BUN ?? process.execPath,
  stackforge: process.env.STACKFORGE_BUILDER_CLI ?? "/usr/local/bin/stackforge",
  confinement: process.env.STACKFORGE_CONFINEMENT === "vm" ? "vm" : "landlock",
};

/**
 * The certificate Cloudflare writes once the container started, when its HTTPS calls go through
 * the Worker (the registry): Bun trusts it on top of its own roots.
 */
const INTERCEPT_CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";

const run: Run = (program, args, options) =>
  new Promise((resolve) => {
    const child = spawn(program, args, {
      cwd: options.cwd,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: root,
        ...(existsSync(INTERCEPT_CA) ? { NODE_EXTRA_CA_CERTS: INTERCEPT_CA } : {}),
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on("line", (text) => options.line?.(text));
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });

let started = false;

const server = createServer((request, response) => {
  void (async () => {
    const path = new URL(request.url ?? "/", "http://builder").pathname;
    if (path === "/contracts" && request.method === "GET") {
      // The fingerprint of the contracts this image was made with.
      response
        .writeHead(200)
        .end(await readFile("/opt/builder/contracts.sha256").catch(() => "unknown"));
      return;
    }
    if (path === "/bundle" && request.method === "GET") {
      // Read first: the status line goes out only once the answer is known.
      let bundle: Buffer;
      try {
        bundle = await readFile(`${layout.out}/${BUNDLE}`);
      } catch {
        response.writeHead(404).end("No bundle.");
        return;
      }
      response.writeHead(200).end(bundle);
      return;
    }
    if (path !== "/build" || request.method !== "POST")
      return void response.writeHead(404).end("Not found.");
    if (started) return void response.writeHead(409).end("This container has built already.");
    started = true;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    await mkdir(layout.source, { recursive: true });
    await writeFile(layout.archive, Buffer.concat(chunks));
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    await build(layout, run, (event) => response.write(`${JSON.stringify(event)}\n`));
    response.end();
  })();
});

server.listen(Number(process.env.STACKFORGE_BUILDER_PORT ?? "8080"), () => {
  const address = server.address();
  // One line for who started it: the port, when it was left to the system (0).
  console.log(JSON.stringify({ port: typeof address === "object" ? address?.port : address }));
});
