import { describe, expect, it } from "vitest";

import { action, app, consume, domainError, z } from "./index.ts";
import { testApp } from "./testing.ts";

const notes = app({
  id: "forgeron.notes",
  name: "Notes",
  modules: ["notes"],
  permissions: {
    "bridges.consume": { level: "sensitive", why: "Turn a note into a task in Tasks." },
  },
});

const fileIssue = consume({
  name: "file-issue",
  app: "forgeron.tasks",
  operation: "file-issue",
  major: 1,
  input: z.object({ team: z.string(), title: z.string().min(1) }),
  output: z.object({ key: z.string() }),
});

const toTask = action(
  {
    name: "notes.toTask",
    description: "Files a task from a note.",
    access: "write",
    input: z.object({ title: z.string() }),
    output: z.object({ key: z.string() }),
  },
  async ({ title }, { bridges }) => bridges.call(fileIssue, { team: "OPS", title }),
);

const tasks = {
  "forgeron.tasks": {
    "file-issue": (input: { team: string; title: string }, person: string) => {
      if (input.team !== "OPS") throw domainError("NOT_FOUND", `No team ${input.team}.`);
      return { key: "OPS-143", by: person };
    },
  },
};

describe("ctx.bridges, the operations of other apps", () => {
  it("calls the provider as the person, and audits the call", async () => {
    const t = testApp({ app: notes, definitions: [{ toTask, fileIssue }], providers: tasks });
    const ada = t.as({ id: "p_ada" });
    await expect(ada.run(toTask, { title: "Order boxes" })).resolves.toEqual({ key: "OPS-143" });
    expect(t.audit.at(-1)).toMatchObject({
      op: "bridge.call",
      resource: "file-issue",
      decision: "allow",
      permission: "bridges.consume",
      actor: { kind: "user", id: "p_ada" },
    });
  });

  it("is unavailable while the provider is not installed", async () => {
    const t = testApp({ app: notes, definitions: [{ toTask, fileIssue }] });
    await expect(t.as({ id: "p_ada" }).run(toTask, { title: "x" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(t.audit.at(-1)).toMatchObject({ op: "bridge.call", decision: "deny" });
  });

  it("gives back the provider's own refusal with its code", async () => {
    const other = action(
      {
        name: "notes.toSales",
        description: "Files in a team that does not exist.",
        access: "write",
        input: z.object({}),
      },
      async (_input, { bridges }) => bridges.call(fileIssue, { team: "SALES", title: "x" }),
    );
    const t = testApp({ app: notes, definitions: [{ other, fileIssue }], providers: tasks });
    await expect(t.as({ id: "p_ada" }).run(other, {})).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "No team SALES.",
    });
  });

  it("checks the input against its own copy of the contract before calling", async () => {
    const t = testApp({ app: notes, definitions: [{ toTask, fileIssue }], providers: tasks });
    await expect(t.as({ id: "p_ada" }).run(toTask, { title: "" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("needs bridges.consume", async () => {
    const t = testApp({
      app: notes,
      definitions: [{ toTask, fileIssue }],
      providers: tasks,
      grants: { except: ["bridges.consume"] },
    });
    await expect(t.as({ id: "p_ada" }).run(toTask, { title: "x" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
