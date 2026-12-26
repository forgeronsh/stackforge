import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BundleSchema, bundleContentProblems } from "@stackforge/contracts/bundle";
import { ManifestSchema, staleBridgeHashes } from "@stackforge/contracts/manifest";
import { WorkerMessage, type Skeleton } from "@stackforge/contracts/worker";
import { afterEach, describe, expect, it } from "vitest";

import { WorkerSession } from "../protocol/session.ts";
import { DEFINITION } from "./definitions.ts";
import { createEngine } from "./engine.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtures = join(here, "../../fixtures");
const alias = {
  "@stackforge/sdk": join(fixtures, "fake-sdk.ts"),
  zod: fileURLToPath(import.meta.resolve("zod")),
};
const info = { worker_version: "0.0.0", runtime: { name: "node" as const, version: "22" } };
const projects: string[] = [];

afterEach(() => {
  for (const dir of projects.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "sf-build-"));
  cpSync(join(fixtures, "hello"), dir, { recursive: true });
  projects.push(dir);
  return dir;
}

type Message = ReturnType<typeof WorkerMessage.parse>;

/** A session on the real engine, with a helper that sends a request and waits for its reply. */
function start(root: string) {
  const sent: Message[] = [];
  const session = new WorkerSession(createEngine({ builderVersion: "0.1.0", alias }), info, (m) =>
    sent.push(WorkerMessage.parse(m)),
  );
  let id = 0;
  const request = async (type: string, fields: Record<string, unknown> = {}) => {
    id += 1;
    const from = sent.length;
    session.receive(JSON.stringify({ type, id, ...fields }));
    await session.idle();
    const mine = sent.slice(from).filter((m) => m.id === id);
    const reply = mine.find((m) => m.type !== "event");
    if (!reply) throw new Error(`no reply to ${type}`);
    return { reply, events: mine.filter((m) => m.type === "event") };
  };
  const hello = () =>
    request("hello", {
      protocol: "worker/1",
      shell_version: "0.1.0",
      project_root: root,
      mode: "build",
    });
  return { session, request, hello, sent };
}

function skeleton(definitions: Skeleton["definitions"] = defs()): Skeleton {
  return {
    analyzer: { name: "test", version: "0" },
    files: [],
    definitions,
    resources: [],
    permissions: [],
  };
}

const at = (path: string) => ({ path, line: 1, column: 1 });
function defs(): Skeleton["definitions"] {
  return [
    { kind: "action", module: "tasks", name: "tasks.create", location: at("x") },
    { kind: "query", module: "tasks", name: "tasks.list", location: at("x") },
    { kind: "table", module: "tasks", name: "tasks", location: at("x") },
    { kind: "entity", module: "tasks", name: "Task", location: at("x") },
    { kind: "event", module: "tasks", name: "task.created", location: at("x") },
    { kind: "bridge", module: "app", name: "bridge", location: at("x") },
  ];
}

function readBundle(dir: string): Map<string, Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/");
    files.set(path, new Uint8Array(readFileSync(join(dir, path))));
  }
  return files;
}

describe("the real engine", () => {
  it("loads the app, compares it with the skeleton and writes a valid Bundle", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    const load = await request("load", { entry: "app.ts", skeleton: skeleton() });
    expect(load.reply.type).toBe("result");
    const result = (load.reply as { result: { definitions: unknown[]; comparison: unknown } })
      .result;
    expect(result.comparison).toEqual({ matched: 6, only_static: [], only_runtime: [] });
    expect(result.definitions).toContainEqual(
      expect.objectContaining({
        kind: "action",
        name: "tasks.create",
        schemas: expect.objectContaining({ input: expect.objectContaining({ type: "object" }) }),
      }),
    );

    const built = await request("bundle", { out_dir: "out/bundle", mode: "development" });
    expect(built.reply).toMatchObject({ type: "result" });
    const out = (built.reply as { result: { bundle_dir: string; digest: string; files: number } })
      .result;
    expect(out.files).toBe(4);

    const files = readBundle(out.bundle_dir);
    const bundle = BundleSchema.parse(
      JSON.parse(new TextDecoder().decode(files.get("bundle.json"))),
    );
    expect(bundle.files.map((f) => f.path)).toEqual([
      "manifest.json",
      "migrations/20261217000000_init.sql",
      "worker/index.js",
      "worker/index.js.map",
    ]);
    expect(await bundleContentProblems(bundle, files)).toEqual([]);

    const manifest = ManifestSchema.parse(
      JSON.parse(new TextDecoder().decode(files.get("manifest.json"))),
    );
    expect(manifest.app).toEqual({
      id: "lea.hello",
      version: "1.0.0",
      name: "Hello",
      summary: "Keep a list of tasks.",
    });
    expect(manifest.actions["tasks.create"]).toMatchObject({
      input: "tasks.create.input",
      output: "Task",
      effect: "write",
      cliArgs: ["title"],
      emits: ["task.created"],
    });
    expect(manifest.tables["tasks"]?.row).toBe("Task");
    expect(manifest.bridges.provides["create-task"]?.action).toBe("tasks.create");
    expect(await staleBridgeHashes(manifest)).toEqual([]);
    expect(manifest.schemas["Task"]).toMatchObject({
      properties: { createdAt: { type: "string", format: "date-time" } },
    });
    expect(manifest.events.emits["task.created"]?.payload).toBe("task.created.payload");
    expect(Object.keys(manifest.schemas).sort()).toEqual([
      "Task",
      "task.created.payload",
      "tasks.create.input",
      "tasks.list.input",
      "tasks.list.output",
    ]);

    const worker = (await import(pathToFileURL(join(out.bundle_dir, "worker/index.js")).href)) as {
      definitions: Array<Record<symbol, { name: string }>>;
    };
    expect(worker.definitions.map((d) => d[DEFINITION]?.name).sort()).toEqual([
      "Task",
      "bridge",
      "lea.hello",
      "task.created",
      "tasks",
      "tasks",
      "tasks.create",
      "tasks.list",
    ]);
  });

  it("gives a document the channel its changes are told on", async () => {
    const root = project();
    writeFileSync(
      join(root, "modules/tasks/actions/body.action.ts"),
      `import { action } from "@stackforge/sdk";
import { z } from "zod";
const options = { name: "tasks.body", description: "The text.", access: "read", write: "write", document: "tasks-body", interfaces: [], input: z.object({}), output: z.object({}) };
export const body = action(options, async () => ({}));
`,
    );
    const { hello, request } = start(root);
    await hello();
    const body = { kind: "action", module: "tasks", name: "tasks.body", location: at("x") };
    const load = await request("load", {
      entry: "app.ts",
      skeleton: skeleton([...defs(), body as never]),
    });
    expect(load.reply).toMatchObject({ type: "result" });
    const built = await request("bundle", { out_dir: "out", mode: "development" });
    expect(built.reply).toMatchObject({ type: "result" });
    const manifest = ManifestSchema.parse(
      JSON.parse(readFileSync(join(root, "out/manifest.json"), "utf8")),
    );
    expect(manifest.actions["tasks.body"]?.interfaces).toEqual([]);
    expect(manifest.resources.queue).toEqual({});
    expect(manifest.resources.realtime).toEqual({
      "tasks-body": { access: "read", send: "read", presence: true, authorize: "tasks.body" },
    });
  });

  it("puts the scripts of the computes in the Bundle, and refuses one that is not there", async () => {
    const root = project();
    const file = join(root, "modules/tasks/computes/forecast.compute.ts");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      `export const forecast = { [Symbol.for("stackforge.definition")]: {
        kind: "compute", name: "tasks.forecast", schemas: {},
        options: { tools: "python", script: "compute/forecast.py", timeout: "90s", outputs: ["a.csv"] },
      } };`,
    );
    const app = join(root, "app.ts");
    writeFileSync(
      app,
      readFileSync(app, "utf8").replace(
        "permissions: {}",
        'permissions: { "compute.run": { level: "sensitive", why: "Forecasts" } }',
      ),
    );
    const { hello, request } = start(root);
    await hello();
    const all = [
      ...defs(),
      { kind: "compute" as const, module: "tasks", name: "tasks.forecast", location: at("x") },
    ];
    await request("load", { entry: "app.ts", skeleton: skeleton(all) });
    const bundle = () => request("bundle", { out_dir: "out/bundle", mode: "development" });
    expect(JSON.stringify((await bundle()).reply)).toContain("SF1042");

    mkdirSync(join(root, "compute"));
    writeFileSync(join(root, "compute/forecast.py"), "print(1)\n");
    expect((await bundle()).reply).toMatchObject({ type: "result" });
    const files = readBundle(join(root, "out/bundle"));
    expect(new TextDecoder().decode(files.get("worker/compute/forecast.py"))).toBe("print(1)\n");
    const { resources } = JSON.parse(new TextDecoder().decode(files.get("manifest.json")));
    expect(resources.computes).toEqual({
      "tasks.forecast": {
        tools: "python",
        script: "worker/compute/forecast.py",
        size: "small",
        timeoutSeconds: 90,
        outputs: ["a.csv"],
      },
    });
  });

  it("gives the same digest for the same source", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    await request("load", { entry: "app.ts", skeleton: skeleton() });
    const digests = [];
    for (const dir of ["out/a", "out/b"]) {
      const built = await request("bundle", { out_dir: dir, mode: "production" });
      digests.push((built.reply as { result: { digest: string } }).result.digest);
    }
    expect(digests[0]).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digests[1]).toBe(digests[0]);
  });

  it("takes the structure from skeleton.manifest and adds the schemas", async () => {
    const root = project();
    const first = start(root);
    await first.hello();
    await first.request("load", { entry: "app.ts", skeleton: skeleton() });
    const built = await first.request("bundle", { out_dir: "out/a", mode: "production" });
    const out = (built.reply as { result: { manifest_path: string; digest: string } }).result;
    const { schemas: _, ...structure } = JSON.parse(readFileSync(out.manifest_path, "utf8")) as {
      schemas: unknown;
      bridges: { provides: Record<string, { hash?: string }> };
    };
    // The Static Analyser leaves the bridge hashes to the worker.
    delete structure.bridges.provides["create-task"]!.hash;

    const second = start(root);
    await second.hello();
    await second.request("load", {
      entry: "app.ts",
      skeleton: { ...skeleton(), manifest: structure },
    });
    const again = await second.request("bundle", { out_dir: "out/b", mode: "production" });
    expect((again.reply as { result: { digest: string } }).result.digest).toBe(out.digest);

    const third = start(root);
    await third.hello();
    const broken = structuredClone(structure) as unknown as {
      actions: Record<string, { input: string }>;
    };
    broken.actions["tasks.create"]!.input = "tasks.create.args";
    await third.request("load", { entry: "app.ts", skeleton: { ...skeleton(), manifest: broken } });
    const refused = await third.request("bundle", { out_dir: "out/c", mode: "production" });
    expect(refused.reply.type).toBe("error");
    expect(JSON.stringify(refused.reply)).toContain("SF3004");
  });

  it("reports what only one side sees (SF3002, SF3003)", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    const partial = defs().filter((d) => d.name !== "tasks.list");
    partial.push({ kind: "job", module: "tasks", name: "cleanup", location: at("x") });
    const load = await request("load", { entry: "app.ts", skeleton: skeleton(partial) });
    const codes = load.events.map((e) => (e as { event: { diagnostic?: { code: string } } }).event);
    expect(codes.map((e) => e.diagnostic?.code).filter(Boolean)).toEqual(["SF3002", "SF3003"]);
  });

  it("fails with SF3001 when a file throws, and SF3005 when it does not parse", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    const file = join(root, "modules/tasks/queries/list-tasks.query.ts");
    writeFileSync(file, 'throw new Error("boom");\nexport const x = 1;\n');
    const thrown = await request("load", { entry: "app.ts", skeleton: skeleton() });
    expect(JSON.stringify(thrown.reply)).toContain("SF3001");
    expect(JSON.stringify(thrown.reply)).toContain("boom");

    writeFileSync(file, "export const x = ;\n");
    const parse = await request("load", { entry: "app.ts", skeleton: skeleton() });
    expect(parse.reply).toMatchObject({ type: "error", error: { kind: "failed" } });
    const diagnostic = (parse.reply as { error: { diagnostics: Array<Record<string, unknown>> } })
      .error.diagnostics[0];
    expect(diagnostic).toMatchObject({
      code: "SF3005",
      location: { path: "modules/tasks/queries/list-tasks.query.ts", line: 1 },
    });
  });

  it("refuses an import that does not resolve (SF3005) instead of leaving it external", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    const file = join(root, "modules/tasks/queries/list-tasks.query.ts");
    writeFileSync(file, `import { nothing } from "no-such-package";\nexport const x = nothing;\n`);
    const load = await request("load", { entry: "app.ts", skeleton: skeleton() });
    expect(load.reply).toMatchObject({ type: "error", error: { kind: "failed" } });
    expect(JSON.stringify(load.reply)).toContain("SF3005");
    expect(JSON.stringify(load.reply)).toContain("no-such-package");
  });

  it("refuses a schema with no JSON form (SF3006)", async () => {
    const root = project();
    const { hello, request } = start(root);
    await hello();
    const file = join(root, "modules/tasks/events/task-created.event.ts");
    writeFileSync(
      file,
      `import { event, z } from "@stackforge/sdk";\nexport const taskCreated = event({ name: "task.created", payload: z.object({ id: z.bigint() }) });\n`,
    );
    const load = await request("load", { entry: "app.ts", skeleton: skeleton() });
    const codes = load.events.map((e) => JSON.stringify(e));
    expect(codes.join()).toContain("SF3006");
    expect(codes.join()).toContain("bigint has no JSON form");
  });

  it("sees a changed file after invalidate", async () => {
    const root = project();
    const { hello, request, session } = start(root);
    await hello();
    await request("load", { entry: "app.ts", skeleton: skeleton() });
    const file = join(root, "modules/tasks/actions/create-task.action.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace('"tasks.create"', '"tasks.add"'));
    session.receive(JSON.stringify({ type: "invalidate", paths: [file] }));
    const early = await request("bundle", { out_dir: "out/a", mode: "development" });
    expect(early.reply).toMatchObject({ type: "error", error: { kind: "out_of_order" } });
    const reload = await request("load", { entry: "app.ts", skeleton: skeleton() });
    const names = (reload.reply as { result: { definitions: Array<{ name: string }> } }).result
      .definitions;
    expect(names.map((d) => d.name)).toContain("tasks.add");
    expect(names.map((d) => d.name)).not.toContain("tasks.create");
  });
});

describe("the worker process", () => {
  const bun = spawnSync("bun", ["--version"]).status === 0;

  it.skipIf(!bun)("writes only protocol lines on stdout", () => {
    // Inside the package, so that zod resolves from its node_modules.
    const root = mkdtempSync(join(here, "../../.tmp-bin-"));
    projects.push(root);
    writeFileSync(
      join(root, "app.ts"),
      'console.log("printed while loading");\nexport default {};\n',
    );
    writeFileSync(join(root, "package.json"), '{ "name": "bin-test", "version": "1.0.0" }\n');
    const lines = [
      {
        type: "hello",
        id: 1,
        protocol: "worker/1",
        shell_version: "0",
        project_root: root,
        mode: "build",
      },
      { type: "load", id: 2, entry: "app.ts", skeleton: skeleton([]) },
      { type: "shutdown", id: 3 },
    ];
    const run = spawnSync("bun", [join(here, "../bin.ts")], {
      cwd: root,
      input: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
      encoding: "utf8",
    });
    const out = run.stdout.split("\n").filter((l) => l.trim() !== "");
    const messages = out.map((line) => WorkerMessage.parse(JSON.parse(line)));
    // The shutdown arrives while the load runs: `busy`, as worker/1 says; stdin then closes.
    const replies = messages.filter((m) => m.type !== "event").map((m) => [m.type, m.id]);
    expect(replies).toEqual(
      expect.arrayContaining([
        ["result", 1],
        ["result", 2],
      ]),
    );
    expect(run.stderr).toContain("printed while loading");
  });
});
