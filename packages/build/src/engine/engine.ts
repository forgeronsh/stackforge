import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { HelloRequest, LoadedDefinition, Skeleton } from "@stackforge/contracts/worker";
import { sha256 } from "@stackforge/contracts";
import type { z } from "zod";

import type { Engine, EngineContext } from "../protocol/engine.ts";
import { EngineFailure } from "../protocol/engine.ts";
import {
  collectDefinitions,
  convertSchemas,
  isCompared,
  isRecord,
  keyOf,
  messageOf,
  schemaEntries,
  type FoundDefinition,
  type ToJsonSchema,
} from "./definitions.ts";
import { buildManifest } from "./manifest.ts";
import { BundleError, bundleOnce } from "./rolldown.ts";
import { listFiles, swapInto, writeIndex } from "./write.ts";

export interface RealEngineOptions {
  /** The project root; `hello.project_root` replaces it. Defaults to the working directory. */
  projectRoot?: string;
  /** The version written as `build.builder`. */
  builderVersion: string;
  /** Import aliases for Rolldown (tests point `@stackforge/sdk` at a stand-in). */
  alias?: Record<string, string>;
}

/** What `load` keeps for the next `bundle`. */
interface Loaded {
  files: string[];
  definitions: FoundDefinition[];
  schemas: Record<string, Record<string, unknown>>;
  refs: Map<string, Record<string, string>>;
  staticManifest: Record<string, unknown> | undefined;
}

/** Folders whose files may declare something; the Static Analyser reads the same ones. */
const SOURCE_DIRS = ["modules", "bridges", "shared"];
const SOURCE_FILE = /\.(ts|tsx|mts|js|jsx|mjs)$/;
const TEST_FILE = /\.(test|spec)\.[a-z]+$/;
const WORK_DIR = ".stackforge/build";

/**
 * The real engine of worker/1: runs the app's definitions to get their Zod schemas (D4: the only
 * part of the manifest that is executed), merges them with the structure the Static Analyser
 * read, bundles the code with Rolldown and writes a Bundle folder (C1), unsigned.
 *
 * Loading bundles the app into a fresh file and imports that file, so a reload after
 * `invalidate` never sees a module from the previous load (the module cache keys on the path).
 */
export function createEngine(options: RealEngineOptions): Engine {
  let root = resolve(options.projectRoot ?? process.cwd());
  let loaded: Loaded | null = null;
  let loads = 0;

  const work = () => join(root, WORK_DIR);

  return {
    hello(request: z.infer<typeof HelloRequest>) {
      root = resolve(request.project_root);
    },

    async load(request, ctx) {
      loaded = null;
      const files = await sourceFiles(root, request.entry, request.skeleton);
      progress(ctx, "bundle", `Bundling ${files.length} files to run them`);
      const n = (loads += 1);
      const dir = join(work(), "load", String(n));
      const input = join(work(), `load-entry-${n}.ts`);
      await mkdir(dir, { recursive: true });
      const viaSdk = hasSdk(root) || options.alias?.["@stackforge/sdk"] !== undefined;
      await writeFile(input, loadEntry(input, root, files, viaSdk));
      try {
        await bundleOnce({
          projectRoot: root,
          input,
          outDir: dir,
          fileName: "load.mjs",
          sourcemap: true,
          minify: false,
          platform: "node",
          ...(options.alias ? { alias: options.alias } : {}),
        });
      } catch (error) {
        if (error instanceof BundleError)
          throw new EngineFailure("The app could not be bundled.", error.diagnostics);
        throw error;
      } finally {
        await rm(input, { force: true });
      }
      checkCancel(ctx);

      progress(ctx, "run", "Running the definitions");
      let mod: { files: Array<[string, Record<string, unknown>]>; toJSONSchema?: ToJsonSchema };
      try {
        mod = (await import(pathToFileURL(join(dir, "load.mjs")).href)) as typeof mod;
      } catch (error) {
        throw new EngineFailure("The app could not be loaded.", [
          {
            code: "SF3001",
            severity: "error",
            message: `Loading the app threw: ${messageOf(error)}`,
          },
        ]);
      } finally {
        void pruneLoads(join(work(), "load"), n);
      }
      if (typeof mod.toJSONSchema !== "function") {
        throw new EngineFailure("The app has no zod 4.", [
          {
            code: "SF3001",
            severity: "error",
            message:
              "zod 4 was not found from the project: add `@stackforge/sdk` (or `zod`) to its dependencies.",
          },
        ]);
      }

      progress(ctx, "schemas", "Writing the schemas as JSON Schema");
      const definitions = collectDefinitions(
        mod.files.map(([path, exports]) => ({ path, exports })),
      );
      const { entries, refs } = schemaEntries(definitions);
      const converted = convertSchemas(entries, mod.toJSONSchema);
      for (const diagnostic of converted.diagnostics) ctx.emit({ kind: "diagnostic", diagnostic });
      const staticManifest = isRecord(request.skeleton["manifest"])
        ? request.skeleton["manifest"]
        : undefined;
      loaded = { files, definitions, schemas: converted.schemas, refs, staticManifest };
      return definitions
        .filter((def) => isCompared(def.kind))
        .map((def) => toLoaded(def, refs, converted.schemas));
    },

    async bundle(request, ctx) {
      const state = loaded;
      if (!state) throw new Error("bundle before a successful load");
      const outDir = resolve(root, request.out_dir);
      const tmp = `${outDir}.tmp-${process.pid}-${Date.now()}`;
      await rm(tmp, { recursive: true, force: true });
      try {
        progress(ctx, "manifest", "Writing manifest.json", 0, 4);
        const pkg = await readJson(join(root, "package.json"));
        const { manifest, diagnostics } = await buildManifest({
          staticPart: state.staticManifest,
          definitions: state.definitions,
          schemas: { ...state.schemas },
          refs: state.refs,
          version: typeof pkg["version"] === "string" ? pkg["version"] : "0.0.0",
        });
        for (const diagnostic of diagnostics.filter((d) => d.severity !== "error"))
          ctx.emit({ kind: "diagnostic", diagnostic });
        if (!manifest) {
          throw new EngineFailure(
            "The manifest is not valid.",
            diagnostics.filter((d) => d.severity === "error"),
          );
        }
        checkCancel(ctx);

        progress(ctx, "bundle", "Bundling the code for the runtime", 1, 4);
        const input = join(work(), "worker-entry.ts");
        await mkdir(work(), { recursive: true });
        const kernel = hasWorkerExport(root);
        if (!kernel) {
          ctx.emit({
            kind: "diagnostic",
            diagnostic: {
              code: "SF3008",
              severity: "warning",
              message:
                "`@stackforge/sdk/worker` was not found from the project: the bundle exports its definitions but cannot serve requests.",
            },
          });
        }
        await writeFile(input, workerEntry(input, root, state.files, kernel));
        try {
          await bundleOnce({
            projectRoot: root,
            input,
            outDir: join(tmp, "worker"),
            fileName: "index.js",
            sourcemap: request.sourcemap,
            minify: request.mode === "production",
            platform: "neutral",
            ...(options.alias ? { alias: options.alias } : {}),
          });
        } catch (error) {
          if (error instanceof BundleError)
            throw new EngineFailure("The app could not be bundled.", error.diagnostics);
          throw error;
        } finally {
          await rm(input, { force: true });
        }
        checkCancel(ctx);

        progress(ctx, "migrations", "Copying the migrations", 2, 4);
        await writeFile(join(tmp, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        await copyMigrations(root, tmp);

        progress(ctx, "write", "Writing bundle.json", 3, 4);
        const index = await writeIndex(tmp, {
          id: manifest.app.id,
          version: manifest.app.version,
          sdk: await sdkVersion(root),
          builder: options.builderVersion,
          sourceDateEpoch: await sourceDateEpoch(root),
          lockfile: await lockfileDigest(root),
          entry: "worker/index.js",
        });
        if (index.diagnostics.length > 0)
          throw new EngineFailure("The bundle does not hold together.", index.diagnostics);
        checkCancel(ctx);
        await swapInto(tmp, outDir);
        return {
          bundle_dir: outDir,
          manifest_path: join(outDir, "manifest.json"),
          digest: index.digest,
          files: index.bundle.files.length,
          bytes: index.bytes,
        };
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },

    invalidate() {
      loaded = null;
    },
  };
}

function toLoaded(
  def: FoundDefinition,
  refs: Map<string, Record<string, string>>,
  schemas: Record<string, Record<string, unknown>>,
): z.infer<typeof LoadedDefinition> {
  const own: Record<string, unknown> = {};
  if (def.kind === "entity" || def.kind === "value_object") {
    const schema = schemas[def.name];
    if (schema) own["schema"] = schema;
  } else {
    for (const [field, id] of Object.entries(refs.get(keyOf(def)) ?? {})) {
      const schema = schemas[id];
      if (schema) own[field] = schema;
    }
  }
  return { kind: def.kind as never, module: def.module, name: def.name, schemas: own };
}

/** The app's entry and every non-test source file the definitions may live in. */
async function sourceFiles(
  root: string,
  entry: string,
  skeleton: z.infer<typeof Skeleton>,
): Promise<string[]> {
  const listed =
    skeleton.files.length > 0
      ? skeleton.files.map((f) => f.path)
      : (
          await Promise.all(
            SOURCE_DIRS.map((dir) =>
              existsSync(join(root, dir))
                ? listFiles(join(root, dir)).then((paths) => paths.map((p) => `${dir}/${p}`))
                : [],
            ),
          )
        ).flat();
  const files = listed.filter(
    (path) =>
      SOURCE_FILE.test(path) &&
      !TEST_FILE.test(path) &&
      !path.endsWith(".d.ts") &&
      SOURCE_DIRS.some((dir) => path.startsWith(`${dir}/`)),
  );
  return [...new Set([entry, ...files])].sort();
}

const importPath = (from: string, root: string, file: string): string => {
  const rel = relative(join(from, ".."), join(root, file)).split(sep).join("/");
  return JSON.stringify(rel.startsWith(".") ? rel : `./${rel}`);
};

/**
 * The entry of a load: every file's exports by path, and zod's converter from the app's own
 * copy of zod, the one its schemas were made with: through the SDK, which re-exports `z`
 * (an app need not depend on zod itself), or from `zod` when there is no SDK.
 */
function loadEntry(input: string, root: string, files: string[], viaSdk: boolean): string {
  const lines = files.map((f, i) => `import * as f${i} from ${importPath(input, root, f)};`);
  return [
    "// Generated by @stackforge/build for one load; deleted after bundling.",
    ...lines,
    `export const files = [${files.map((f, i) => `[${JSON.stringify(f)}, f${i}]`).join(", ")}];`,
    viaSdk
      ? 'import { z } from "@stackforge/sdk";\nexport const toJSONSchema = z.toJSONSchema;'
      : 'export { toJSONSchema } from "zod";',
    "",
  ].join("\n");
}

/**
 * The entry of the runtime bundle (worker/index.js): `definitions`, and a default export with
 * `fetch(request, env, ctx)` built by `createWorker` of `@stackforge/sdk/worker`.
 */
function workerEntry(input: string, root: string, files: string[], kernel: boolean): string {
  const lines = files.map((f, i) => `import * as f${i} from ${importPath(input, root, f)};`);
  return [
    "// Generated by @stackforge/build: the module the runtime loads.",
    ...(kernel ? ['import { createWorker } from "@stackforge/sdk/worker";'] : []),
    ...lines,
    'const DEFINITION = Symbol.for("stackforge.definition");',
    `const found = [${files.map((_, i) => `f${i}`).join(", ")}].flatMap((m) => Object.values(m));`,
    "export const definitions = [...new Set(found.filter((v) => v !== null && (typeof v === 'object' || typeof v === 'function') && DEFINITION in v))];",
    kernel ? "export default createWorker({ definitions });" : "export default { definitions };",
    "",
  ].join("\n");
}

function hasSdk(root: string): boolean {
  return existsSync(join(root, "node_modules", "@stackforge", "sdk", "package.json"));
}

function hasWorkerExport(root: string): boolean {
  const path = join(root, "node_modules", "@stackforge", "sdk", "package.json");
  if (!existsSync(path)) return false;
  try {
    const pkg = JSON.parse(readFileSync(path, "utf8")) as { exports?: unknown };
    return isRecord(pkg.exports) && "./worker" in pkg.exports;
  } catch {
    return false;
  }
}

function progress(
  ctx: EngineContext,
  phase: string,
  message: string,
  done: number | null = null,
  total: number | null = null,
): void {
  ctx.emit({ kind: "progress", phase, message, done, total });
}

/** Stops between steps once the shell cancelled; the session answers `cancelled`. */
function checkCancel(ctx: EngineContext): void {
  if (ctx.cancel.cancelled) throw new Error("cancelled");
}

/** Keeps only the newest load folder: older ones are already imported or useless. */
async function pruneLoads(dir: string, keep: number): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => Number(name) < keep)
      .map((name) => rm(join(dir, name), { recursive: true, force: true })),
  );
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

/** migrations/*.sql of the project, as they are (C1 checks their names). */
async function copyMigrations(root: string, out: string): Promise<void> {
  const dir = join(root, "migrations");
  if (!existsSync(dir)) return;
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  if (names.length === 0) return;
  await mkdir(join(out, "migrations"), { recursive: true });
  for (const name of names) {
    await writeFile(join(out, "migrations", name), await readFile(join(dir, name)));
  }
}

async function sdkVersion(root: string): Promise<string> {
  const pkg = await readJson(join(root, "node_modules", "@stackforge", "sdk", "package.json"));
  return typeof pkg["version"] === "string" ? pkg["version"] : "0.0.0";
}

/**
 * Every timestamp of the bundle: SOURCE_DATE_EPOCH when set (reproducible builds), else
 * 1980-01-01, the earliest a ZIP can hold. Never the clock, so that two builds of the same
 * source give the same digest.
 */
async function sourceDateEpoch(_root: string): Promise<number> {
  const env = Number(process.env["SOURCE_DATE_EPOCH"]);
  return Number.isInteger(env) && env >= 315532800 ? env : 315532800;
}

const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];

/** The digest of the lockfile the dependencies came from (empty when there is none). */
async function lockfileDigest(root: string): Promise<string> {
  for (const name of LOCKFILES) {
    const path = join(root, name);
    if (existsSync(path)) return sha256(new Uint8Array(await readFile(path)));
  }
  return sha256("");
}
