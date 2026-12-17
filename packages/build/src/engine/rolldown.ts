import { readFile } from "node:fs/promises";

import { rolldown, type Plugin } from "rolldown";

import type { Diagnostic } from "@stackforge/contracts/worker";

import { messageOf } from "./definitions.ts";

export interface BundleOptions {
  projectRoot: string;
  /** Absolute path of the generated entry. */
  input: string;
  outDir: string;
  /** The entry's file name; `[hash]` in it is replaced by a hash of the content. */
  fileName: string;
  sourcemap: boolean;
  minify: boolean;
  /** Where the bundle runs: the worker itself while loading, the runtime, or the browser. */
  platform: "node" | "neutral" | "browser";
  alias?: Record<string, string>;
  /** Expressions replaced at build time (`process.env.NODE_ENV` for React in the browser). */
  define?: Record<string, string>;
}

/** Thrown when Rolldown refuses the app; carries SF3005 diagnostics with their location. */
export class BundleError extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(diagnostics: Diagnostic[]) {
    super(diagnostics[0]?.message ?? "Bundling failed.");
    this.diagnostics = diagnostics;
  }
}

/**
 * One ES module with every import inlined (no code splitting): what the runtime loads, or what
 * the browser loads for the pages. Returns the files written, relative to `outDir` (the entry
 * first, then a stylesheet when the code imports CSS).
 */
export async function bundleOnce(options: BundleOptions): Promise<string[]> {
  const unresolved: Diagnostic[] = [];
  let build;
  let written: string[] = [];
  try {
    build = await rolldown({
      input: options.input,
      plugins: [stylesheets(options.platform === "browser")],
      cwd: options.projectRoot,
      platform: options.platform,
      logLevel: "warn",
      onLog: (_level, log) => {
        // Rolldown leaves an import it cannot resolve as external, with a warning: the runtime
        // would then fail on it. The app is refused here instead.
        if (log.code === "UNRESOLVED_IMPORT")
          unresolved.push(...diagnosticsOf(log, options.projectRoot));
      },
      ...(options.platform === "neutral"
        ? {
            resolve: {
              // The app runs where workerd runs: a package's workerd build first (no node:*).
              conditionNames: ["workerd", "worker", "import", "module", "default"],
              mainFields: ["module", "main"],
              ...(options.alias ? { alias: options.alias } : {}),
            },
          }
        : options.alias
          ? { resolve: { alias: options.alias } }
          : {}),
      ...(options.platform === "browser"
        ? {
            transform: {
              jsx: "react-jsx" as const,
              ...(options.define ? { define: options.define } : {}),
            },
          }
        : {}),
    });
    const output = await build.write({
      dir: options.outDir,
      format: "esm",
      entryFileNames: options.fileName,
      sourcemap: options.sourcemap,
      minify: options.minify,
      codeSplitting: false,
      assetFileNames: options.fileName.includes("[hash]")
        ? "[name]-[hash][extname]"
        : "[name][extname]",
    });
    written = output.output.map((file) => file.fileName).filter((name) => !name.endsWith(".map"));
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw new BundleError(diagnosticsOf(error, options.projectRoot));
  } finally {
    await build?.close();
  }
  if (unresolved.length > 0) throw new BundleError(unresolved);
  return written;
}

/**
 * Rolldown no longer bundles CSS: an imported .css file becomes an empty module here, and in the
 * browser's bundle the files are joined, in the order the modules run, into one stylesheet beside
 * the entry (`app-<hash>.css`). `url()` is left as written: point it at a file of public/ by its
 * absolute path (`/logo.svg`).
 */
function stylesheets(emit: boolean): Plugin {
  const sources = new Map<string, string>();
  return {
    name: "stackforge:stylesheets",
    async load(id) {
      if (!id.endsWith(".css")) return null;
      if (emit) sources.set(id, await readFile(id, "utf8"));
      return { code: "", moduleType: "js", moduleSideEffects: true };
    },
    generateBundle(_options, bundle) {
      if (!emit || sources.size === 0) return;
      const entry = Object.values(bundle).find((file) => file.type === "chunk" && file.isEntry);
      // The modules' imports, depth first in source order: the order the browser would apply
      // the stylesheets in, the same on every build.
      const css: string[] = [];
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        const text = sources.get(id);
        if (text !== undefined) css.push(text);
        for (const next of this.getModuleInfo(id)?.importedIds ?? []) visit(next);
      };
      if (entry?.type === "chunk" && entry.facadeModuleId) visit(entry.facadeModuleId);
      for (const id of [...sources.keys()].sort()) visit(id);
      this.emitFile({ type: "asset", name: "app.css", source: css.join("\n") });
    },
  };
}

/** Rolldown's errors (one, or an aggregate under `errors`) as SF3005 diagnostics. */
function diagnosticsOf(error: unknown, projectRoot: string): Diagnostic[] {
  const nested = (error as { errors?: unknown } | null)?.errors;
  const errors: unknown[] = Array.isArray(nested) ? nested : [error];
  return errors.map((item) => {
    const record = (typeof item === "object" && item !== null ? item : {}) as {
      id?: string;
      loc?: { line?: number; column?: number; file?: string };
    };
    const file = record.loc?.file ?? record.id;
    const path = file?.startsWith(projectRoot) ? file.slice(projectRoot.length + 1) : file;
    const line = record.loc?.line;
    return {
      code: "SF3005",
      severity: "error" as const,
      message: `Bundling the app failed: ${firstLine(messageOf(item))}`,
      location:
        path && line
          ? {
              path,
              line,
              column: (record.loc?.column ?? 0) + 1,
              end_line: null,
              end_column: null,
            }
          : null,
    };
  });
}

const firstLine = (text: string): string => text.split("\n").find((l) => l.trim() !== "") ?? text;
