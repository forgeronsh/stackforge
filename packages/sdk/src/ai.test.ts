import { z } from "zod";
import { describe, expect, it } from "vitest";

import { action, app, query } from "./index.ts";
import { portable, jsonSchemaOf } from "./runtime/schema.ts";
import { script, testApp, type Scripted } from "./testing.ts";

const Notes = app({
  id: "dev.forgeron.notes",
  name: "Notes",
  description: "Notes.",
  permissions: { "ai.tokens": { level: "sensitive", why: "Sums up notes." } },
  resources: { blob: { maxSize: "10MB", types: ["application/pdf"] } },
  modules: [],
});

const Priority = z.object({ priority: z.enum(["low", "urgent"]), due: z.date().optional() });

const sum = action(
  {
    name: "notes.sum",
    description: "Sums up.",
    access: "write",
    input: z.object({ key: z.string().optional() }),
  },
  async ({ key }, { ai }) => {
    const reply = await ai.text({
      model: "fast",
      system: "Be short.",
      prompt: "Hello",
      ...(key === undefined ? {} : { key }),
    });
    return { text: reply.text, cut: reply.cut, cost: reply.usage.costMicros };
  },
);
const sort = action(
  { name: "notes.sort", description: "Sorts.", access: "write", input: z.object({}) },
  async (_, { ai }) =>
    (await ai.object({ model: "fast", prompt: "Sort this", output: Priority })).value,
);
const list = action(
  { name: "notes.list", description: "Lists.", access: "write", input: z.object({}) },
  async (_, { ai }) =>
    (await ai.object({ model: "fast", prompt: "List", output: z.array(z.string()) })).value,
);
const read = action(
  { name: "notes.read", description: "Reads a file.", access: "write", input: z.object({}) },
  async (_, { ai, files }) => {
    await files.put("in/plan.pdf", new Uint8Array([1, 2, 3]), { contentType: "application/pdf" });
    return (await ai.text({ model: "smart", prompt: ["What is it?", { file: "in/plan.pdf" }] }))
      .text;
  },
);
const follow = query(
  { name: "notes.follow", description: "Streams.", access: "read", input: z.object({}) },
  async (_, { ai }) => {
    const answer = ai.stream({ model: "fast", prompt: "Hello" });
    const words: string[] = [];
    for await (const word of answer) words.push(word);
    return { words, whole: (await answer.reply()).text };
  },
);

const mount = (steps: Scripted[]) => {
  const ai = script(steps);
  return { ai, app: testApp({ app: Notes, definitions: [sum, sort, list, read, follow], ai }) };
};

describe("ctx.ai", () => {
  it("asks a model, and the audit says what it cost", async () => {
    const t = mount([{ text: "Hi." }]);
    expect(await t.app.run(sum, {})).toEqual({ text: "Hi.", cut: false, cost: 0 });
    expect(t.ai.calls[0]).toMatchObject({
      model: "fast",
      messages: [
        { role: "system", content: [{ type: "text", text: "Be short." }] },
        { role: "user", content: [{ type: "text", text: "Hello" }] },
      ],
    });
    expect(t.app.audit.at(-1)).toMatchObject({
      op: "ai.generate",
      decision: "allow",
      resource: "fast",
    });
  });

  it("gives the same answer for the same key, paid once", async () => {
    const t = mount([{ text: "One." }]);
    await t.app.run(sum, { key: "k" });
    expect(await t.app.run(sum, { key: "k" })).toMatchObject({ text: "One." });
    expect(t.ai.calls).toHaveLength(1);
  });

  it("fails as a test asks, and a lost answer is not paid twice", async () => {
    const t = mount([{ text: "One." }]);
    t.app.fail("ai.generate", { on: "smart" });
    t.app.fail("ai.generate", { times: 1, answerLost: true });
    await expect(t.app.run(sum, { key: "k" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await t.app.run(sum, { key: "k" })).toMatchObject({ text: "One." });
    expect(t.ai.calls).toHaveLength(1);
  });

  it("reads an object, and asks once more for a wrong one", async () => {
    const t = mount([
      { object: { priority: "soon" } },
      { text: '```json\n{"priority":"urgent","due":"2027-01-02T00:00:00Z"}\n```' },
    ]);
    expect(await t.app.run(sort, {})).toEqual({
      priority: "urgent",
      due: new Date("2027-01-02T00:00:00Z"),
    });
    expect(t.ai.calls[0]!.output!.strict).toBe(false);
    expect(t.ai.calls[1]!.messages).toHaveLength(3);
    const never = mount([{ text: "no" }, { text: "no" }]);
    await expect(never.app.run(sort, {})).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("wraps what is not an object", async () => {
    const t = mount([{ object: { value: ["a"] } }]);
    expect(await t.app.run(list, {})).toEqual(["a"]);
    expect(t.ai.calls[0]!.output).toMatchObject({ strict: true, schema: { type: "object" } });
  });

  it("gives a file of the app by its key", async () => {
    const t = mount([{ text: "A plan." }]);
    await t.app.run(read, {});
    expect(t.ai.calls[0]!.messages[0]!.content[1]).toEqual({
      type: "file",
      media_type: "application/pdf",
      data: "AQID",
      name: "plan.pdf",
    });
  });

  it("streams, and an answer cut halfway is an error", async () => {
    const t = mount([{ text: "Hello to you" }, { fails: "cut", text: "Hey" }]);
    expect(await t.app.run(follow, {})).toEqual({
      words: ["Hello ", "to ", "you"],
      whole: "Hello to you",
    });
    await expect(t.app.run(follow, {})).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("tells each failure apart", async () => {
    for (const [fails, code] of [
      ["budget", "RATE_LIMITED"],
      ["model", "FORBIDDEN"],
      ["setup", "UNAVAILABLE"],
      ["down", "UNAVAILABLE"],
      ["declined", "PRECONDITION_FAILED"],
    ] as const)
      await expect(mount([{ fails }]).app.run(sum, {})).rejects.toMatchObject({ code });
    expect(await mount([{ fails: "length", text: "Hey" }]).app.run(sum, {})).toMatchObject({
      cut: true,
    });
    await expect(mount([{ fails: "length", text: "{" }]).app.run(sort, {})).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    const none = testApp({ app: Notes, definitions: [sum] });
    await expect(none.run(sum, {})).rejects.toMatchObject({
      code: "UNAVAILABLE",
      details: { diagnostic: "SF4021" },
    });
    const refused = testApp({ app: Notes, definitions: [sum], grants: { except: ["ai.tokens"] } });
    await expect(refused.run(sum, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("portable", () => {
  it("keeps what every provider takes and says the rest in words", () => {
    const schema = z.object({
      title: z.string().max(20).describe("Its title"),
      count: z.int(),
      minLength: z.union([z.literal("a"), z.null()]),
    });
    expect(portable(jsonSchemaOf(schema, "input"))).toEqual({
      strict: true,
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["title", "count", "minLength"],
        properties: {
          title: { type: "string", description: "Its title (maxLength: 20)" },
          count: { type: "integer" },
          minLength: { anyOf: [{ type: "string", const: "a" }, { type: "null" }] },
        },
      },
    });
    expect(
      portable(jsonSchemaOf(z.object({ tags: z.record(z.string(), z.string()) }), "input")).strict,
    ).toBe(false);
  });
});
