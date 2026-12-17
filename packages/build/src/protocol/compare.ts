import type { DefinitionRef, Diagnostic, Skeleton } from "@stackforge/contracts/worker";
import type { z } from "zod";

type Ref = z.infer<typeof DefinitionRef>;
type StaticDefinition = z.infer<typeof Skeleton>["definitions"][number];

const keyOf = (ref: Ref) => `${ref.kind}:${ref.module}:${ref.name}`;
const refOf = (ref: Ref): Ref => ({ kind: ref.kind, module: ref.module, name: ref.name });

export interface Comparison {
  matched: number;
  only_static: Ref[];
  only_runtime: Ref[];
  diagnostics: Diagnostic[];
}

/**
 * D4 hybrid: sf-analyze reads the definitions without running the app, the worker runs them.
 * Both must see the same set. A definition only one side sees breaks the static rules (a
 * definition made in a condition, a loop, or with a computed name), so it is an error.
 */
export function compareDefinitions(statics: StaticDefinition[], runtime: Ref[]): Comparison {
  const seen = new Map(runtime.map((ref) => [keyOf(ref), ref]));
  const onlyStatic: Ref[] = [];
  const diagnostics: Diagnostic[] = [];
  let matched = 0;
  for (const def of statics) {
    if (seen.delete(keyOf(def))) {
      matched += 1;
      continue;
    }
    onlyStatic.push(refOf(def));
    diagnostics.push({
      code: "SF3002",
      severity: "error",
      message: `The ${def.kind} \`${def.name}\` of module \`${def.module}\` is written in the code but does not exist when the app runs.`,
      location: {
        path: def.location.path,
        line: def.location.line,
        column: def.location.column,
        end_line: null,
        end_column: null,
      },
    });
  }
  const onlyRuntime = [...seen.values()].map(refOf);
  for (const ref of onlyRuntime) {
    diagnostics.push({
      code: "SF3003",
      severity: "error",
      message: `The ${ref.kind} \`${ref.name}\` of module \`${ref.module}\` exists when the app runs but cannot be read from the code: define it at module scope with a literal name.`,
      location: null,
    });
  }
  return { matched, only_static: onlyStatic, only_runtime: onlyRuntime, diagnostics };
}
