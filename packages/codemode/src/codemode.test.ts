import { describe, expect, it } from "vitest";

import { buildCatalog, type AppTools, type Operation } from "./catalog.ts";
import { runInSandbox } from "./sandbox.ts";
import { schemaToTs } from "./schema-ts.ts";
import {
  callCodeMode,
  execute,
  instructions,
  search,
  toToolResult,
  type ToolResult,
} from "./tools.ts";

// Two apps as their /mcp lists them for a person (the shapes the SDK writes).
const APPS: AppTools[] = [
  {
    app: "notes",
    name: "Notes",
    summary: "Notes of the team.",
    tools: [
      {
        name: "notes_list",
        description: "List the notes, newest first. limit caps the list.",
        inputSchema: { type: "object", properties: { limit: { type: "integer", default: 10 } } },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      {
        name: "notes_write",
        description: "Write a note.",
        inputSchema: {
          type: "object",
          properties: { title: { type: "string", minLength: 1 } },
          required: ["title"],
        },
        outputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            at: { type: "string", format: "date-time" },
          },
          required: ["id", "title", "at"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "notes_purgeAll",
        description: "Delete every note.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
    ],
  },
  {
    app: "tasks",
    name: "Tasks",
    tools: [
      {
        name: "issues_list",
        description:
          "List issues with filters: team, status family, assignee, due date. Newest first.",
        inputSchema: {
          type: "object",
          properties: {
            teamIds: { type: "array", items: { type: "string" } },
            families: {
              type: "array",
              items: { type: "string", enum: ["backlog", "started", "completed"] },
            },
            dueBefore: { type: "string" },
          },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "issues_markDuplicate",
        description: "Mark an issue as the duplicate of another.",
        inputSchema: {
          type: "object",
          properties: { issue: { type: "string" }, of: { type: "string" } },
          required: ["issue", "of"],
        },
        annotations: { readOnlyHint: false },
      },
    ],
  },
];

const catalog = buildCatalog(APPS);

/** A bridge that answers like the SDK's /mcp, and remembers what reached the apps. */
function fakeBridge(answer?: (op: Operation, input: unknown) => ToolResult) {
  const sent: Array<{ call: string; tool: string; input: unknown }> = [];
  const bridge = {
    async call(op: Operation, input: unknown): Promise<ToolResult> {
      sent.push({ call: op.call, tool: op.tool, input });
      if (answer) return answer(op, input);
      if (op.call === "notes.list")
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { id: "n1", title: "Gate" },
                { id: "n2", title: "Boxes" },
              ]),
            },
          ],
        };
      if (op.call === "notes.write") {
        const value = {
          id: "n3",
          title: (input as { title: string }).title,
          at: "2027-01-01T09:00:00.000Z",
        };
        return {
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: value,
        };
      }
      return { content: [{ type: "text", text: "Done." }] };
    },
  };
  return { bridge, sent };
}

describe("the sandbox", () => {
  it("runs an async arrow function and gives back what it returns", async () => {
    const run = await runInSandbox({ code: "async () => [1, 2, 3].map((x) => x * 2)" });
    expect(run).toEqual({ result: [2, 4, 6], logs: [] });
  });

  it("has nothing of the host: no fetch, require, process or timers", async () => {
    const run = await runInSandbox({
      code: "async () => [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof globalThis.__host]",
    });
    expect(run.result).toEqual(["undefined", "undefined", "undefined", "undefined", "undefined"]);
  });

  it("keeps console.log as logs", async () => {
    const run = await runInSandbox({
      code: 'async () => { console.log("a", { b: 1 }); return 1; }',
    });
    expect(run.logs).toEqual(['a {"b":1}']);
  });

  it("stops a script that loops forever", async () => {
    const run = await runInSandbox({
      code: "async () => { for (;;) {} }",
      limits: { timeoutMs: 200 },
    });
    expect(run.error).toMatch(/Time out/);
  });

  it("stops a script that takes too much memory", async () => {
    const run = await runInSandbox({
      code: "async () => { const a = []; for (;;) a.push('x'.repeat(1000)); }",
      limits: { memoryBytes: 8 * 1024 * 1024 },
    });
    expect(run.error).toMatch(/memory/i);
  }, 30_000);

  it("gives the error a script throws, and a syntax error", async () => {
    expect(
      (await runInSandbox({ code: 'async () => { throw new TypeError("nope"); }' })).error,
    ).toBe("TypeError: nope");
    expect((await runInSandbox({ code: "async () => {" })).error).toMatch(/SyntaxError/);
  });
});

describe("JSON Schema as TypeScript", () => {
  it("writes objects, optional fields, arrays, enums and nullable values", () => {
    expect(
      schemaToTs({
        type: "object",
        properties: {
          id: { type: "string" },
          n: { type: "integer" },
          tags: { type: "array", items: { type: "string" } },
          kind: { enum: ["a", "b"] },
          at: { type: ["string", "null"] },
          "odd-key": { type: "boolean" },
        },
        required: ["id", "kind"],
      }),
    ).toBe(
      '{ id: string; n?: number; tags?: string[]; kind: "a" | "b"; at?: string | null; "odd-key"?: boolean }',
    );
    expect(
      schemaToTs({ type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } }),
    ).toBe("(string | number)[]");
    expect(schemaToTs({ type: "object" })).toBe("Record<string, unknown>");
  });
});

describe("the catalog", () => {
  it("names each operation <app>.<module>.<verb> and sorts its access from the annotations", () => {
    expect(catalog.operations.map((o) => [o.call, o.tool, o.access])).toEqual([
      ["notes.list", "notes_list", "read"],
      ["notes.purgeAll", "notes_purgeAll", "destructive"],
      ["notes.write", "notes_write", "write"],
      ["tasks.issues.list", "issues_list", "read"],
      ["tasks.issues.markDuplicate", "issues_markDuplicate", "write"],
    ]);
    expect(catalog.apps).toEqual([
      { app: "notes", name: "Notes", summary: "Notes of the team.", operations: 3 },
      { app: "tasks", name: "Tasks", summary: "", operations: 2 },
    ]);
  });

  it("gives each operation a summary and a TypeScript signature", () => {
    const write = catalog.operations.find((o) => o.call === "notes.write");
    expect(write?.summary).toBe("Write a note.");
    expect(write?.signature).toBe(
      "/** Write a note. */\nnotes.write(input: { title: string }): Promise<{ id: string; title: string; at: string }>;",
    );
    expect(catalog.operations.find((o) => o.call === "notes.purgeAll")?.signature).toContain(
      "notes.purgeAll(input?: {})",
    );
  });

  it("tells the model which apps it has", () => {
    expect(instructions("Acme", catalog)).toContain(
      "The apps of Acme you can use: notes (Notes), tasks (Tasks).",
    );
  });
});

describe("search", () => {
  it("finds operations by words, the best first", async () => {
    const report = await search('async () => catalog.find("overdue issues due date")', catalog);
    expect(report.error).toBeUndefined();
    const found = report.result as Array<{ call: string }>;
    expect(found[0]).toEqual({
      call: "tasks.issues.list",
      access: "read",
      summary: "List issues with filters: team, status family, assignee, due date.",
    });
  });

  it("describes one operation, and says when it does not exist", async () => {
    const report = await search(
      'async () => catalog.describe("tasks.issues.markDuplicate")',
      catalog,
    );
    expect(report.result).toMatchObject({
      access: "write",
      signature: expect.stringContaining("issue: string; of: string"),
    });
    expect((await search('async () => catalog.describe("tasks.nope")', catalog)).error).toMatch(
      /No operation tasks\.nope/,
    );
  });

  it("reads no data: there is no apps object in a search", async () => {
    expect((await search("async () => typeof apps", catalog)).result).toBe("undefined");
  });
});

describe("execute", () => {
  it("calls the apps through the bridge and returns what the script keeps", async () => {
    const { bridge, sent } = fakeBridge();
    const report = await execute(
      "async () => (await apps.notes.list({ limit: 5 })).map((n) => n.title)",
      catalog,
      bridge,
    );
    expect(report.result).toEqual(["Gate", "Boxes"]);
    expect(sent).toEqual([{ call: "notes.list", tool: "notes_list", input: { limit: 5 } }]);
    expect(report.calls).toEqual([{ call: "notes.list", access: "read", outcome: "ok" }]);
  });

  it("makes a write a preview, and sends it only through apps.apply", async () => {
    const { bridge, sent } = fakeBridge();
    const preview = await execute(
      'async () => apps.notes.write({ title: "Order boxes" })',
      catalog,
      bridge,
    );
    expect(preview.result).toMatchObject({
      preview: true,
      call: "notes.write",
      access: "write",
      wouldSend: { title: "Order boxes" },
    });
    expect(sent).toEqual([]);
    const applied = await execute(
      'async () => apps.apply.notes.write({ title: "Order boxes" })',
      catalog,
      bridge,
    );
    expect(applied.result).toEqual({
      id: "n3",
      title: "Order boxes",
      at: "2027-01-01T09:00:00.000Z",
    });
    expect(applied.calls).toEqual([{ call: "notes.write", access: "write", outcome: "ok" }]);
    expect(sent).toHaveLength(1);
  });

  it("previews a destructive call too", async () => {
    const { bridge, sent } = fakeBridge();
    const report = await execute("async () => apps.notes.purgeAll()", catalog, bridge);
    expect(report.result).toMatchObject({ preview: true, access: "destructive" });
    expect(sent).toEqual([]);
  });

  it("throws an app's refusal with its code, which the script can catch", async () => {
    const { bridge } = fakeBridge(() => ({
      content: [{ type: "text", text: "NOT_FOUND: No issue OPS-9." }],
      structuredContent: { error: { code: "NOT_FOUND", message: "No issue OPS-9." } },
      isError: true,
    }));
    const caught = await execute(
      'async () => { try { await apps.apply.tasks.issues.markDuplicate({ issue: "OPS-9", of: "OPS-1" }); } catch (e) { return [e.code, e.message]; } }',
      catalog,
      bridge,
    );
    expect(caught.result).toEqual(["NOT_FOUND", "NOT_FOUND: No issue OPS-9."]);
    expect(caught.calls).toEqual([
      { call: "tasks.issues.markDuplicate", access: "write", outcome: "error", code: "NOT_FOUND" },
    ]);
    const thrown = await execute(
      'async () => apps.tasks.issues.list({ teamIds: ["x"] })',
      catalog,
      bridge,
    );
    expect(thrown.error).toBe("AppError: NOT_FOUND: No issue OPS-9.");
  });

  it("refuses a call that is not in the person's catalog", async () => {
    const { bridge, sent } = fakeBridge();
    const report = await execute(
      "async () => apps.admin.members.remove({ id: 'p_ada' })",
      catalog,
      bridge,
    );
    expect(report.error).toMatch(/Unknown call apps\.admin\.members\.remove/);
    expect(report.calls).toEqual([
      { call: "admin.members.remove", access: null, outcome: "unknown" },
    ]);
    expect(sent).toEqual([]);
  });

  it("stops after the most calls one script may make", async () => {
    const { bridge, sent } = fakeBridge();
    const report = await execute(
      "async () => { for (let i = 0; i < 10; i++) await apps.notes.list(); }",
      catalog,
      bridge,
      { maxHostCalls: 3 },
    );
    expect(report.error).toMatch(/Too many calls: at most 3/);
    expect(sent).toHaveLength(3);
  });
});

describe("the tool result", () => {
  it("is the result, the calls and the logs as JSON, an error flagged", async () => {
    const { bridge } = fakeBridge();
    const report = await callCodeMode(
      "execute",
      { code: 'async () => { console.log("hi"); return apps.notes.list(); }' },
      { catalog, bridge },
    );
    const result = toToolResult(report!);
    expect(JSON.parse(result.content![0]!.text!)).toEqual({
      result: [
        { id: "n1", title: "Gate" },
        { id: "n2", title: "Boxes" },
      ],
      calls: [{ call: "notes.list", access: "read", outcome: "ok" }],
      logs: ["hi"],
    });
    expect(result.isError).toBeUndefined();
    const failed = toToolResult(
      (await callCodeMode("search", { code: "async () => nope" }, { catalog, bridge })) as never,
    );
    expect(failed.isError).toBe(true);
  });

  it("is cut when it is too long, and says so", () => {
    const result = toToolResult({ result: "x".repeat(500), calls: [], logs: [] }, 100);
    expect(result.content![0]!.text).toMatch(/--- CUT at 100 characters/);
  });

  it("asks for code, and leaves other tool names alone", async () => {
    const { bridge } = fakeBridge();
    expect(await callCodeMode("execute", {}, { catalog, bridge })).toMatchObject({
      error: expect.stringMatching(/needs `code`/),
    });
    expect(await callCodeMode("notes_list", {}, { catalog, bridge })).toBeUndefined();
  });
});

describe("the sandbox of the host", () => {
  it("runs scripts on the QuickJS a host gives", async () => {
    const { loadSandbox, useSandbox } = await import("./sandbox.ts");
    const given = await loadSandbox();
    useSandbox(given);
    expect(await loadSandbox()).toBe(given);
    const run = await runInSandbox({ code: "async () => 6 * 7" });
    expect(run.result).toBe(42);
  });
});
