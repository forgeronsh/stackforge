import { HostFake } from "@stackforge/testing";
import { describe, expect, it, vi } from "vitest";

import { action, app, entity, event, query, vo, z } from "./index.ts";
import { createWorker } from "./worker.ts";

const notes = app({
  id: "moreau.notes",
  name: "Notes",
  summary: "Notes of the team.",
  modules: ["notes"],
});

const Tag = vo("Tag", z.object({ label: z.string(), color: z.string().default("grey") }));
const Place = vo("Place", z.object({ city: z.string().describe("Where it is.") }));
const Note = entity(
  "Note",
  z.object({ id: z.string(), title: z.string(), at: z.date(), tags: z.array(Tag) }),
);
interface Branch {
  title: string;
  children: Branch[];
}
const Branch: z.ZodType<Branch> = z.object({
  title: z.string(),
  get children() {
    return z.array(Branch);
  },
});

const definitions = [
  notes,
  event({
    name: "note.written",
    description: "A note was written.",
    payload: z.object({ note: Note }),
    webhook: true,
  }),
  event({ name: "note.read", payload: z.object({ secret: z.string() }) }),
  query(
    {
      name: "notes.list",
      description: "List the notes.",
      access: "read",
      input: z.object({ limit: z.int().min(1).default(10), near: Place.optional() }),
      output: z.array(Note),
    },
    () => [],
  ),
  query(
    {
      name: "notes.tree",
      description: "The notes as a tree.",
      access: "read",
      input: z.object({}),
      output: Branch,
    },
    () => ({ title: "", children: [] }),
  ),
  action(
    {
      name: "notes.write",
      description: "Write a note.",
      access: "write",
      input: z.object({ title: z.string(), at: z.date().optional(), tags: z.array(Tag) }),
      output: Note,
    },
    () => undefined as never,
  ),
  action(
    {
      name: "notes.purgeAll",
      description: "Delete every note.",
      access: "delete",
      input: z.object({ place: Place }),
    },
    () => undefined,
  ),
  action(
    {
      name: "notes.pin",
      description: "Pin a note.",
      access: "write",
      input: z.object({ id: z.string() }),
      interfaces: ["web"],
    },
    () => undefined,
  ),
];

async function read(actor?: object, init: RequestInit = {}) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const host = new HostFake({
    recording: "host-api/1",
    name: "openapi",
    description: "The description of the API on the in-memory host",
    now: "2027-01-01T09:00:00Z",
    app: { id: "moreau.notes", version: "1.0.0" },
    resources: [],
    tickets: {},
  });
  const worker = createWorker({
    definitions: definitions as never,
    connect: () => ({ call: async (call) => host.call(call) }),
  });
  const response = await worker.fetch(
    new Request("http://app/api/openapi.json", {
      ...init,
      ...(actor ? { headers: { "x-stackforge-actor": JSON.stringify(actor) } } : {}),
    }),
    { dev: actor === undefined },
  );
  return { status: response.status, body: (await response.json()) as any };
}

/** Every `$ref` of the document, resolved: one that leads nowhere breaks a generator. */
function refs(body: any): string[] {
  const found = [...JSON.stringify(body).matchAll(/"\$ref":"([^"]+)"/g)].map(([, ref]) => ref!);
  const leads = (to: string) =>
    to
      .slice(2)
      .split("/")
      .reduce((at, key) => at?.[key], body) !== undefined;
  expect(found.filter((to) => !leads(to))).toEqual([]);
  return found;
}

const machine = (...levels: string[]) => ({ kind: "machine", machine: "mch_1", levels });

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const answer = (body: any, name: string) =>
  body.paths[`/api/${name}`].post.responses["200"].content["application/json"].schema;

describe("the description of an app's API", () => {
  it("offers a key on actions, to call again without doing it twice", async () => {
    const { body } = await read();
    const keys = (name: string) =>
      (body.paths[`/api/${name}`].post.parameters ?? []).map((p: { name: string }) => p.name);
    expect(keys("notes.write")).toEqual(["Idempotency-Key"]);
    expect(keys("notes.list")).toEqual([]);
  });

  it("describes each call the API offers, as a POST", async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      openapi: "3.1.1",
      info: { title: "Notes", description: "Notes of the team." },
      tags: [{ name: "notes" }],
      security: [{ machineKey: [] }],
    });
    // notes.pin is for the pages only.
    expect(Object.keys(body.paths)).toEqual([
      "/api/notes.list",
      "/api/notes.purgeAll",
      "/api/notes.tree",
      "/api/notes.write",
    ]);
    const { post } = body.paths["/api/notes.list"];
    expect(post).toMatchObject({
      operationId: "notesList",
      summary: "List the notes.",
      "x-stackforge-access": "read",
      requestBody: { content: { "application/json": { schema: ref("NotesListInput") } } },
    });
    expect(answer(body, "notes.list")).toMatchObject({
      properties: { ok: { const: true }, result: ref("NotesListResult") },
      required: ["ok", "result"],
    });
    // An action that returns nothing answers `{ ok: true }`.
    expect(answer(body, "notes.purgeAll")).toEqual({
      type: "object",
      properties: { ok: { type: "boolean", const: true } },
      required: ["ok"],
    });
    expect(refs(body)).toContain("#/components/responses/Error429");
  });

  it("names an entity once, and apart where an input takes another shape", async () => {
    const { body } = await read();
    const { schemas } = body.components;
    expect(schemas.NotesListResult).toMatchObject({ type: "array", items: ref("Note") });
    expect(answer(body, "notes.write").properties.result).toEqual(ref("Note"));
    // The default of `color` is always answered, and may be left out of an input.
    expect(schemas.Tag.required).toEqual(["label", "color"]);
    expect(schemas.TagInput.required).toEqual(["label"]);
    expect(schemas.NotesWriteInput.properties.tags.items).toEqual(ref("TagInput"));
    expect(schemas.Place.properties.city.description).toBe("Where it is.");
    expect(schemas).not.toHaveProperty("PlaceInput");
    expect(schemas.NotesTreeResult.properties.children.items).toEqual(ref("NotesTreeResult"));
    for (const [name, schema] of Object.entries<any>(schemas)) expect(schema.title).toBe(name);
  });

  it("lets an answer grow: a client made today takes one more field", async () => {
    const { body } = await read();
    expect(JSON.stringify(body)).not.toContain("additionalProperties");
  });

  it("shows a caller the calls their levels allow, and no other schema", async () => {
    const { body } = await read(machine("read"));
    expect(Object.keys(body.paths)).toEqual(["/api/notes.list", "/api/notes.tree"]);
    expect(Object.keys(body.components.schemas).sort()).toEqual([
      "Error",
      "Note",
      "NoteWrittenEvent",
      "NotesListInput",
      "NotesListResult",
      "NotesTreeInput",
      "NotesTreeResult",
      "Place",
      "Tag",
    ]);
    refs(body);
    // The names are the same whoever reads them.
    const { body: writer } = await read(machine("write"));
    refs(writer);
    expect(Object.keys(writer.components.schemas)).toContain("TagInput");
  });

  it("describes the events that leave the app, as they are sent", async () => {
    const { body } = await read(machine("read"));
    expect(Object.keys(body.webhooks)).toEqual(["note.written"]);
    const { post } = body.webhooks["note.written"];
    expect(post).toMatchObject({ operationId: "onNoteWritten", summary: "A note was written." });
    expect(post.parameters.map((header: any) => header.name)).toEqual([
      "webhook-id",
      "webhook-timestamp",
      "webhook-signature",
    ]);
    expect(post.requestBody.content["application/json"].schema.properties).toMatchObject({
      type: { const: "note.written" },
      data: ref("NoteWrittenEvent"),
    });
    expect(body.components.schemas.NoteWrittenEvent.properties.note).toEqual(ref("Note"));
  });

  it("is for who has an account, and is only read", async () => {
    expect(await read({ kind: "anyone", id: "vis_1" })).toMatchObject({ status: 404 });
    expect(await read({ kind: "guest", id: "gst_1", levels: [] })).toMatchObject({ status: 404 });
    expect(await read({})).toMatchObject({
      status: 401,
      body: { ok: false, error: { code: "UNAUTHENTICATED" } },
    });
    expect(await read(undefined, { method: "POST" })).toMatchObject({ status: 405 });
  });
});
