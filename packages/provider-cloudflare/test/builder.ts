/**
 * The containers of Forgeron Cloud on this computer, for the tests: their servers, started anew for
 * each Durable Object in an empty folder of its own.
 *
 * The builder (`builder/main.ts`) installs the dependencies from the lockfile and builds with the
 * real `stackforge`, seeing nothing of the project's folder but the source that was sent. The box
 * of `compute()` (`crates/sf-compute/python/cloud.py`) runs scripts with the Python of this computer.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../builder/main.ts", import.meta.url).href);

const BOX = fileURLToPath(
  new URL("../../../crates/sf-compute/python/cloud.py", import.meta.url).href,
);

interface Container {
  child: ChildProcess;
  root: string;
  port: Promise<number>;
}

function start(
  program: string,
  main: string,
  environment: (root: string) => Record<string, string>,
): Container {
  const root = mkdtempSync(join(tmpdir(), "sf-container-"));
  const child = spawn(program, [main], {
    cwd: root,
    env: { PATH: process.env.PATH ?? "", ...environment(root) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = new Promise<number>((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the container stopped (${code})`)));
    createInterface({ input: child.stdout! }).once("line", (line) => {
      resolve((JSON.parse(line) as { port: number }).port);
    });
  });
  return { child, root, port };
}

const startBuilder = (stackforge: string) =>
  start(process.execPath, MAIN, (root) => ({
    STACKFORGE_BUILDER_ROOT: root,
    STACKFORGE_BUILDER_PORT: "0",
    STACKFORGE_BUILDER_CLI: stackforge,
    // As in the image: what runs there is alone in its VM.
    STACKFORGE_CONFINEMENT: "vm",
  }));

const startBox = () =>
  start("python3", BOX, (root) => {
    mkdirSync(join(root, "work"));
    return {
      STACKFORGE_BOX_WORK: join(root, "work"),
      STACKFORGE_BOX_SCRIPT: join(root, "script.py"),
      STACKFORGE_BOX_PORT: "0",
    };
  });

const bodyOf = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

interface Containers {
  address: string;
  /** How many are up. */
  up(): number;
  dispose(): void;
}

/** `address` is what `SF_TEST_BUILDER` reaches, `stackforge` the CLI they run. */
export const localBuilders = (stackforge: string) => containers(() => startBuilder(stackforge));

/** `address` is what `SF_TEST_BOX` reaches. */
export const localBoxes = () => containers(startBox);

async function containers(make: () => Container): Promise<Containers> {
  const running = new Map<string, Container>();
  const stop = (build: string) => {
    const container = running.get(build);
    running.delete(build);
    if (container === undefined) return;
    container.child.kill("SIGKILL");
    rmSync(container.root, { recursive: true, force: true });
  };
  const server = createServer((request, response) => {
    void (async () => {
      const build = String(request.headers["x-test-build"]);
      if (request.method === "DELETE") {
        stop(build);
        return void response.writeHead(204).end();
      }
      const container = running.get(build) ?? make();
      running.set(build, container);
      const body = await bodyOf(request);
      const answer = await fetch(`http://127.0.0.1:${await container.port}${request.url}`, {
        method: request.method ?? "GET",
        ...(body.length === 0 ? {} : { body }),
      });
      response.writeHead(answer.status);
      for await (const chunk of answer.body ?? []) response.write(chunk);
      response.end();
    })().catch((error: unknown) => response.writeHead(502).end(String(error)));
  });
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
  return {
    address: `127.0.0.1:${port}`,
    up: () => running.size,
    dispose() {
      server.close();
      for (const build of running.keys()) stop(build);
    },
  };
}
