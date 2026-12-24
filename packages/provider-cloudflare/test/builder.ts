/**
 * The builders of Forgeron Cloud on this computer, for the end-to-end tests: the server of the
 * builder's container (`builder/main.ts`), started anew for each build in an empty folder of its
 * own, home included. It installs the dependencies from the lockfile and builds with the real
 * `stackforge`, seeing nothing of the project's folder but the source that was sent.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../builder/main.ts", import.meta.url).href);

interface Builder {
  child: ChildProcess;
  root: string;
  port: Promise<number>;
}

function startBuilder(stackforge: string): Builder {
  const root = mkdtempSync(join(tmpdir(), "sf-builder-"));
  const child = spawn(process.execPath, [MAIN], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "",
      STACKFORGE_BUILDER_ROOT: root,
      STACKFORGE_BUILDER_PORT: "0",
      STACKFORGE_BUILDER_CLI: stackforge,
      // As in the image: what runs there is alone in its VM.
      STACKFORGE_CONFINEMENT: "vm",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = new Promise<number>((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the builder stopped (${code})`)));
    createInterface({ input: child.stdout! }).once("line", (line) => {
      resolve((JSON.parse(line) as { port: number }).port);
    });
  });
  return { child, root, port };
}

const bodyOf = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/** Starts them; `address` is what `SF_TEST_BUILDER` reaches, `stackforge` the CLI they run. */
export async function localBuilders(
  stackforge: string,
): Promise<{ address: string; dispose(): void }> {
  const builders = new Map<string, Builder>();
  const stop = (build: string) => {
    const builder = builders.get(build);
    builders.delete(build);
    if (builder === undefined) return;
    builder.child.kill("SIGKILL");
    rmSync(builder.root, { recursive: true, force: true });
  };
  const server = createServer((request, response) => {
    void (async () => {
      const build = String(request.headers["x-test-build"]);
      if (request.method === "DELETE") {
        stop(build);
        return void response.writeHead(204).end();
      }
      const builder = builders.get(build) ?? startBuilder(stackforge);
      builders.set(build, builder);
      const body = await bodyOf(request);
      const answer = await fetch(`http://127.0.0.1:${await builder.port}${request.url}`, {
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
    dispose() {
      server.close();
      for (const build of builders.keys()) stop(build);
    },
  };
}
