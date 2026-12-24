import { z } from "zod";

import type { Interface } from "../app.ts";
import { StackforgeError, isStackforgeError } from "../errors.ts";
import type { OperationDefinition } from "../operations.ts";
import { toJson } from "./codec.ts";
import type { Caller, Engine } from "./engine.ts";

/*
 * The app's MCP endpoint (P1-10): its actions and queries as tools for Claude and other agents,
 * at POST /mcp of the app. The official TypeScript SDK (@modelcontextprotocol/server, v2) speaks
 * the protocol: revision 2026-07-28 (stateless, one POST per request) and the 2025 clients
 * through its stateless fallback. It is loaded on the first MCP request only, so an app that is
 * never asked over MCP does not pay for it at start.
 *
 * What a person sees is what a person may do: tools/list holds only the tools whose access level
 * the caller has, and a call goes through the same engine as the HTTP API (access, input,
 * batch, events), so a tool behaves exactly like `POST /api/<name>`.
 */

/** Where the app serves MCP (a path the manifest reserves). */
export const MCP_PATH = "/mcp";

type ObjectSchema = { type: "object"; [key: string]: unknown };

/** A tool as tools/list shows it. */
interface ToolDescriptor {
  name: string;
  title: string;
  description: string;
  inputSchema: ObjectSchema;
  outputSchema?: ObjectSchema;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

/**
 * The tool name of an operation. Clients such as the Claude API accept only letters, digits,
 * `_` and `-` in a tool name, while an operation is `module.verb`: the dot becomes `_`. An
 * operation name has no `_` (ActionName in the manifest contract), so the mapping goes both ways.
 */
export const toolName = (operation: string): string => operation.replaceAll(".", "_");
export const operationName = (tool: string): string => tool.replaceAll("_", ".");

/** The interfaces of app.ts when it names none: MCP needs a permission, so it is asked for. */
const DEFAULT_INTERFACES: readonly Interface[] = ["web", "api", "cli"];

/** True when app.ts offers MCP. */
export function offersMcp(engine: Engine): boolean {
  return (engine.registry.app.interfaces ?? DEFAULT_INTERFACES).includes("mcp");
}

/** The operations an app offers over MCP, sorted by name so that the list is stable. */
function mcpOperations(engine: Engine): OperationDefinition[] {
  if (!offersMcp(engine)) return [];
  const appInterfaces = engine.registry.app.interfaces ?? DEFAULT_INTERFACES;
  return [...engine.registry.operations.values()]
    .filter((d) => (d.options.interfaces ?? appInterfaces).includes("mcp"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The tools `levels` may call: one per operation offered over MCP whose access level it has. */
function toolsFor(engine: Engine, levels: readonly string[]): ToolDescriptor[] {
  return mcpOperations(engine)
    .filter((d) => levels.includes(d.options.access))
    .map(describeTool);
}

function describeTool(definition: OperationDefinition): ToolDescriptor {
  const { options } = definition;
  const read = definition.effect === "read";
  const output = options.output === undefined ? undefined : jsonSchemaOf(options.output, "output");
  return {
    name: toolName(definition.name),
    title: titleOf(definition.name),
    description: options.description,
    inputSchema: { ...jsonSchemaOf(options.input, "input"), type: "object" },
    // structuredContent is sent for an object result only (the 2025 clients want an object).
    ...(output !== undefined && output["type"] === "object"
      ? { outputSchema: { ...output, type: "object" as const } }
      : {}),
    annotations: {
      readOnlyHint: read,
      // A client asks the person first for a destructive tool: what `confirm` asks for.
      destructiveHint: !read && (options.confirm === true || options.access === "delete"),
      idempotentHint: read,
      openWorldHint: false,
    },
  };
}

/** `deals.moveStage` → "Deals: move stage", for the client's list of tools. */
function titleOf(name: string): string {
  const [module = name, ...rest] = name.split(".");
  const verb = rest
    .join(" ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll("-", " ")
    .toLowerCase();
  const head = module.charAt(0).toUpperCase() + module.slice(1).replaceAll("-", " ");
  return verb === "" ? head : `${head}: ${verb}`;
}

/** The JSON Schema of an input or output, as the build writes it: a date is an ISO string. */
function jsonSchemaOf(schema: z.ZodType, io: "input" | "output"): Record<string, unknown> {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    unrepresentable: "any",
    override: (ctx) => {
      const type = (ctx.zodSchema as unknown as { _zod: { def: { type: string } } })._zod.def.type;
      if (type === "date") Object.assign(ctx.jsonSchema, { type: "string", format: "date-time" });
    },
  });
  return json as Record<string, unknown>;
}

/** The result of a tool call: the JSON as text, and as structuredContent when it is an object. */
function toolResult(value: unknown) {
  const json = toJson(value === undefined ? null : value);
  const text = json === null ? "Done." : JSON.stringify(json, null, 2);
  const isObject = typeof json === "object" && json !== null && !Array.isArray(json);
  return {
    content: [{ type: "text" as const, text }],
    ...(isObject ? { structuredContent: json as Record<string, unknown> } : {}),
  };
}

/**
 * A refusal or a failure the model can act on, as an MCP tool error (`isError`): the code and
 * the message, then where the input failed. Same codes as the HTTP API.
 */
function toolError(error: StackforgeError) {
  const lines = [`${error.code}: ${error.message}`];
  for (const issue of error.details.issues ?? [])
    lines.push(`- ${issue.path.join(".") || "(input)"}: ${issue.message}`);
  if (error.details.permission !== undefined)
    lines.push(`Missing permission: ${error.details.permission}.`);
  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
    structuredContent: { error: error.toJSON() },
    isError: true,
  };
}

export interface McpEndpointOptions {
  engine: Engine;
  /** Who a request acts for: the front door's actor, as for the HTTP API. */
  caller: (request: Request) => Caller;
  /** Called once per tool call, for the audit: the tool, who called it and how it ended. */
  audit: (call: { tool: string; caller: Caller; outcome: "ok" | "error" | "denied" }) => void;
}

type Handler = { fetch(request: Request): Promise<Response> };

/**
 * The fetch of the app's MCP endpoint, for the request it is made for: its `caller` holds that
 * request's capability, which a Worker cannot use from another request. The SDK is imported on
 * the first request, and only once.
 */
export function mcpEndpoint(options: McpEndpointOptions): Handler {
  return { fetch: async (request) => (await createHandler(options)).fetch(request) };
}

async function createHandler({ engine, caller, audit }: McpEndpointOptions): Promise<Handler> {
  const { Server, ProtocolError, ProtocolErrorCode, createMcpHandler } =
    await import("@modelcontextprotocol/server");
  const app = engine.registry.app;

  return createMcpHandler(
    ({ requestInfo }) => {
      if (requestInfo === undefined) throw new Error("The MCP endpoint is served over HTTP only.");
      const who = caller(requestInfo);
      const server = new Server(
        { name: app.id, title: app.name, version: "0.0.0" },
        {
          capabilities: { tools: {} },
          instructions: app.description ?? app.summary ?? `The tools of ${app.name}.`,
        },
      );
      server.setRequestHandler("tools/list", () => ({
        tools: toolsFor(engine, who.person.levels),
      }));
      server.setRequestHandler("tools/call", async (request) => {
        const tool = request.params.name;
        const definition = mcpOperations(engine).find((d) => toolName(d.name) === tool);
        // A tool the person may not call does not exist for them: same answer as an unknown one.
        if (definition === undefined || !who.person.levels.includes(definition.options.access)) {
          audit({ tool, caller: who, outcome: "denied" });
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${tool}`);
        }
        if (!engine.granted("mcp.expose")) {
          audit({ tool, caller: who, outcome: "denied" });
          return toolError(
            new StackforgeError("FORBIDDEN", "This app may not offer its tools to assistants.", {
              permission: "mcp.expose",
            }),
          );
        }
        try {
          const result = await engine.run(definition, request.params.arguments ?? {}, who);
          audit({ tool, caller: who, outcome: "ok" });
          return toolResult(result);
        } catch (error) {
          audit({ tool, caller: who, outcome: "error" });
          who.recorder?.fail(error);
          if (isStackforgeError(error)) return toolError(error);
          throw error;
        }
      });
      return server;
    },
    { legacy: "stateless", responseMode: "json", logger: silentLogger },
  );
}

/** The SDK logs rejected requests to the console; the app's own log is enough. */
const silentLogger = { debug() {}, warn() {} };
