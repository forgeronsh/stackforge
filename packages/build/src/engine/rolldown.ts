import { rolldown } from "rolldown";

import type { Diagnostic } from "@stackforge/contracts/worker";

import { messageOf } from "./definitions.ts";

export interface BundleOptions {
  projectRoot: string;
  /** Absolute path of the generated entry. */
  input: string;
  outDir: string;
  fileName: string;
  sourcemap: boolean;
  minify: boolean;
  /** Where the bundle runs: the worker itself while loading, or the runtime. */
  platform: "node" | "neutral";
  alias?: Record<string, string>;
}

/** Thrown when Rolldown refuses the app; carries SF3005 diagnostics with their location. */
export class BundleError extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(diagnostics: Diagnostic[]) {
    super(diagnostics[0]?.message ?? "Bundling failed.");
    this.diagnostics = diagnostics;
  }
}

/** One ES module with every import inlined (no code splitting): what the runtime loads. */
export async function bundleOnce(options: BundleOptions): Promise<void> {
  const unresolved: Diagnostic[] = [];
  let build;
  try {
    build = await rolldown({
      input: options.input,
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
    });
    await build.write({
      dir: options.outDir,
      format: "esm",
      entryFileNames: options.fileName,
      sourcemap: options.sourcemap,
      minify: options.minify,
      codeSplitting: false,
    });
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw new BundleError(diagnosticsOf(error, options.projectRoot));
  } finally {
    await build?.close();
  }
  if (unresolved.length > 0) throw new BundleError(unresolved);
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
