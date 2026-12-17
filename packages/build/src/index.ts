/** The build worker: loads an app's definitions, bundles it, and speaks worker/1 (C5) to the shell. */
export { compareDefinitions, type Comparison } from "./protocol/compare.ts";
export { CancelToken, EngineFailure, type Engine, type EngineContext } from "./protocol/engine.ts";
export { fixtureEngine } from "./protocol/fixture-engine.ts";
export { WorkerSession, type SessionInfo } from "./protocol/session.ts";
export { serveStdio } from "./protocol/stdio.ts";
export { createEngine, type RealEngineOptions } from "./engine/engine.ts";
export { DEFINITION, definitionOf, type SdkDefinition } from "./engine/definitions.ts";
