/**
 * Bundles an app as the build worker's entry does: every definition found in its files, then
 * `createWorker`, with a package's workerd build first (no node:*). Gives the modules as the
 * platform's Worker Loader takes them, in JSON.
 */
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { build } from "rolldown";

export const root = fileURLToPath(new URL("../../../", import.meta.url).href);

/** The entry of an app whose definitions are the exports of `imports` (absolute paths). */
export function entryOf(imports: string[]): string {
  return [
    `import { createWorker } from ${JSON.stringify(join(root, "packages/sdk/src/worker.ts"))};`,
    ...imports.map((f, i) => `import * as f${i} from ${JSON.stringify(f)};`),
    'const DEFINITION = Symbol.for("stackforge.definition");',
    `const found = [${imports.map((_, i) => `f${i}`).join(", ")}].flatMap((m) => Object.values(m));`,
    "const definitions = [...new Set(found.filter((v) => v !== null && (typeof v === 'object' || typeof v === 'function') && DEFINITION in v))];",
    "export default createWorker({ definitions });",
  ].join("\n");
}

/** Bundles virtual modules (`sf-entry` first) into the JSON of the app's modules. */
export async function bundle(sources: Record<string, string>): Promise<string> {
  const out = await build({
    input: "sf-entry",
    platform: "neutral",
    resolve: {
      conditionNames: ["workerd", "worker", "import", "module", "default"],
      mainFields: ["module", "main"],
    },
    write: false,
    plugins: [
      {
        name: "virtual",
        resolveId: (id) => (id in sources ? id : null),
        load: (id) => sources[id] ?? null,
      },
    ],
    output: { format: "esm", inlineDynamicImports: true },
  });
  const chunk = out.output.find((o) => o.type === "chunk" && o.isEntry);
  if (!chunk || chunk.type !== "chunk") throw new Error("no entry chunk");
  return JSON.stringify({ mainModule: "app.js", modules: { "app.js": chunk.code } });
}
