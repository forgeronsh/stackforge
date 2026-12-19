import { describe, expect, it } from "vitest";

import { Button, Row, Section, run } from "./mobile.ts";
import { app, definitionOf, screen, table, z } from "./index.ts";
import { testApp } from "./testing.ts";

const tasks = app({
  id: "moreau.tasks",
  name: "Tasks",
  summary: "Tasks of the team.",
  modules: ["tasks"],
  interfaces: ["web"],
});

const Task = z.object({ id: z.string(), title: z.string() });
const tasksTable = table("tasks", { row: Task });

const inbox = screen(
  { name: "tasks.inbox", description: "What is waiting for me.", access: "read", home: true },
  async (_params, ctx) => {
    const rows = await (
      ctx as unknown as { tasks: { list(): Promise<z.infer<typeof Task>[]> } }
    ).tasks.list();
    return {
      title: "Inbox",
      blocks: [
        Section({
          title: "Open",
          children: rows.map((t) => Row({ key: t.id, title: t.title })),
        }),
        Button({ label: "Close all", onPress: run("tasks.close_all", {}, { confirm: "Sure?" }) }),
      ],
    };
  },
);

const detail = screen(
  {
    name: "tasks.detail",
    description: "One task.",
    access: "write",
    params: z.object({ id: z.string() }),
  },
  ({ id }) => ({ title: `Task ${id}`, blocks: [] }),
);

const broken = screen(
  { name: "tasks.broken", description: "Returns a bad tree.", access: "read" },
  () => ({ title: "x", blocks: [{ type: "webview" } as never] }),
);

describe("screen()", () => {
  it("declares its literal options and its params schema", () => {
    const info = definitionOf(detail)!;
    expect(info.kind).toBe("screen");
    expect(info.name).toBe("tasks.detail");
    expect(info.options).toMatchObject({ access: "write" });
    expect(info.schemas.params).toBeDefined();
  });

  it("renders a screen as blocks/1", async () => {
    const t = testApp({ app: tasks, definitions: [tasks, tasksTable, inbox, detail, broken] });
    await t.seed(tasksTable, { id: "t1", title: "Fix login" });
    const out = await t.screen(inbox);
    expect(out.format).toBe("blocks/1");
    expect(out.blocks[0]).toMatchObject({ type: "section", children: [{ key: "t1" }] });
  });

  it("checks the parameters and the access level", async () => {
    const t = testApp({ app: tasks, definitions: [tasks, tasksTable, inbox, detail, broken] });
    await expect(t.screen(detail, { id: 3 as never })).rejects.toThrow(/Invalid parameters/);
    const reader = t.as({ levels: ["read"] });
    await expect(reader.screen(detail, { id: "t1" })).rejects.toThrow(/access level/);
  });

  it("never lets a bad tree reach the phone", async () => {
    const t = testApp({ app: tasks, definitions: [tasks, tasksTable, inbox, detail, broken] });
    await expect(t.screen(broken)).rejects.toThrow(/Invalid blocks\/1/);
  });
});
