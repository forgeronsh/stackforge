import { HostFake } from "@stackforge/testing";
import { describe, expect, it, vi } from "vitest";

import { action, app, domainError, query, z } from "./index.ts";
import { operationName, toolName } from "./runtime/mcp.ts";
import { createWorker } from "./worker.ts";

const notes = app({
  id: "moreau.notes",
  name: "Notes",
  summary: "Notes of the team.",
  modules: ["notes"],
  interfaces: ["web", "api", "mcp"],
  permissions: { "mcp.expose": { level: "sensitive", why: "Let Claude read and write notes." } },
});

const Note = z.object({ id: z.string(), title: z.string(), at: z.date() });

const write = action(
  {
    name: "notes.write",
    description: "Write a note.",
    access: "write",
    input: z.object({ title: z.string().trim().min(1) }),
    output: Note,
  },
  ({ title }) => {
    if (title === "taken") throw domainError("CONFLICT", "A note has this title already.");
    return { id: "nte_1", title, at: new Date("2027-01-01T09:00:00Z") };
  },
);

const list = query(
  {
    name: "notes.list",
    description: "List the notes.",
    access: "read",
    input: z.object({ limit: z.int().min(1).default(10) }),
    output: z.array(Note),
  },
  () => [],
);

const purge = action(
  {
    name: "notes.purgeAll",
    description: "Delete every note.",
    access: "delete",
    confirm: true,
    input: z.object({}),
  },
  () => undefined,
);

const webOnly = action(
  {
    name: "notes.pin",
    description: "Pin a note on the board.",
    access: "write",
    input: z.object({ id: z.string() }),
    interfaces: ["web"],
  },
  () => undefined,
);

function serve(definitions: unknown[] = [notes, write, list, purge, webOnly]) {
  const host = new HostFake({
    recording: "host-api/1",
    name: "mcp",
    description: "The app's MCP endpoint on the in-memory host",
    now: "2027-01-01T09:00:00Z",
    app: { id: "moreau.notes", version: "1.0.0" },
    resources: [],
    tickets: {},
  });
  return createWorker({
    definitions: definitions as never,
    connect: () => ({ call: async (call) => host.call(call) }),
  });
}

const VERSION = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": VERSION,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

let id = 0;
/** A 2026-07-28 request: the metadata in _meta, mirrored in the headers. */
function rpc(method: string, params: Record<string, unknown> = {}, actor?: object) {
  id += 1;
  return new Request("http://app/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": VERSION,
      "mcp-method": method,
      ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
      ...(actor ? { "x-stackforge-actor": JSON.stringify(actor) } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
}

type Rpc = { result?: any; error?: { code: number; message: string } };

async function send(worker: ReturnType<typeof serve>, request: Request, dev = true) {
  const response = await worker.fetch(request, { dev });
  return { status: response.status, body: (await response.json()) as Rpc };
}

const quiet = () => vi.spyOn(console, "log").mockImplementation(() => {});

describe("the MCP endpoint of an app", () => {
  it("lists the tools offered over MCP, sorted, with their schemas and hints", async () => {
    quiet();
    const { body } = await send(serve(), rpc("tools/list"));
    const tools = body.result.tools as any[];
    expect(tools.map((t) => t.name)).toEqual(["notes_list", "notes_purgeAll", "notes_write"]);
    const [listTool, purgeTool, writeTool] = tools;
    expect(writeTool).toMatchObject({
      title: "Notes: write",
      description: "Write a note.",
      inputSchema: { type: "object", required: ["title"] },
      outputSchema: { type: "object", properties: { at: { format: "date-time" } } },
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
    expect(listTool.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    // An array result has no outputSchema: structuredContent is for objects only.
    expect(listTool.outputSchema).toBeUndefined();
    expect(purgeTool).toMatchObject({
      title: "Notes: purge all",
      annotations: { destructiveHint: true },
    });
  });

  it("shows a person only the tools their access level allows", async () => {
    quiet();
    const reader = { kind: "user", id: "ada", levels: ["read"] };
    const { body } = await send(serve(), rpc("tools/list", {}, reader), false);
    expect((body.result.tools as any[]).map((t) => t.name)).toEqual(["notes_list"]);
  });

  it("runs a tool through the engine and answers JSON text and structuredContent", async () => {
    const log = quiet();
    const { status, body } = await send(
      serve(),
      rpc("tools/call", { name: "notes_write", arguments: { title: " Roof " } }),
    );
    expect(status).toBe(200);
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent).toEqual({
      id: "nte_1",
      title: "Roof",
      at: "2027-01-01T09:00:00.000Z",
    });
    expect(JSON.parse(body.result.content[0].text)).toEqual(body.result.structuredContent);
    const audit = log.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((l) => l.kind === "audit");
    expect(audit).toEqual([
      expect.objectContaining({
        op: "mcp.call",
        decision: "allow",
        reason: "tool notes_write ok",
        actor: { kind: "user", id: "dev" },
      }),
    ]);
  });

  it("answers a refused input or a domain rule as a tool error the model can fix", async () => {
    quiet();
    const worker = serve();
    const invalid = await send(
      worker,
      rpc("tools/call", { name: "notes_write", arguments: { title: "  " } }),
    );
    expect(invalid.body.result.isError).toBe(true);
    expect(invalid.body.result.content[0].text).toMatch(/^INVALID_INPUT: .*\n- title: /);
    const conflict = await send(
      worker,
      rpc("tools/call", { name: "notes_write", arguments: { title: "taken" } }),
    );
    expect(conflict.body.result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "CONFLICT" } },
    });
  });

  it("treats a tool the person may not call as unknown, and audits the refusal", async () => {
    const log = quiet();
    const reader = { kind: "user", id: "ada", levels: ["read"] };
    const worker = serve();
    for (const name of ["notes_write", "notes_pin", "notes_nothing"]) {
      const { body } = await send(
        worker,
        rpc("tools/call", { name, arguments: {} }, reader),
        false,
      );
      expect(body.error).toEqual({ code: -32602, message: `Unknown tool: ${name}` });
    }
    const denied = log.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((l) => l.kind === "audit" && l.decision === "deny");
    expect(denied.map((d) => d.actor.id)).toEqual(["ada", "ada", "ada"]);
  });

  it("serves the 2025 clients that open with initialize", async () => {
    quiet();
    const worker = serve();
    const legacy = (body: object) =>
      new Request("http://app/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      });
    const init = await worker.fetch(
      legacy({
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "old", version: "1" },
        },
      }),
      { dev: true },
    );
    expect(init.status).toBe(200);
    expect(await init.text()).toContain('"serverInfo":{"name":"moreau.notes"');
    const listed = await worker.fetch(legacy({ id: 2, method: "tools/list", params: {} }), {
      dev: true,
    });
    expect(await listed.text()).toContain('"name":"notes_write"');
  });

  it("answers server/discover with the app's name and instructions", async () => {
    quiet();
    const { body } = await send(serve(), rpc("server/discover"));
    expect(body.result).toMatchObject({
      supportedVersions: expect.arrayContaining([VERSION]),
      capabilities: { tools: {} },
      instructions: "Notes of the team.",
    });
  });

  it("refuses GET, and an app whose app.ts does not offer MCP", async () => {
    quiet();
    const get = await serve().fetch(new Request("http://app/mcp"), { dev: true });
    expect(get.status).toBe(405);
    const closed = app({ id: "moreau.closed", name: "Closed", modules: ["notes"] });
    const response = await serve([closed, write]).fetch(rpc("tools/list"), { dev: true });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});

describe("tool names", () => {
  it("turn the dots of an operation into underscores, and back", () => {
    for (const name of ["deals.move", "billing.invoices.sendReminder", "crm-sync.run-now"]) {
      expect(toolName(name)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(operationName(toolName(name))).toBe(name);
    }
  });
});
