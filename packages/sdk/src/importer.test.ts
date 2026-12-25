// Imports and exports on the real store of the runs, with a process that dies halfway.
import type { HostReply } from "@stackforge/contracts/host-api";
import { AppDatabase, Failure, WorkStore, keepHistory } from "@stackforge/host-core";
import { HostFake, memorySqlite } from "@stackforge/testing";
import { describe, expect, it } from "vitest";

import {
  app,
  domainError,
  exporter,
  importer,
  one,
  readSheet,
  table,
  tableSql,
  writeSheet,
  z,
} from "./index.ts";
import type { Branded } from "./definition.ts";
import { Engine } from "./runtime/engine.ts";

const T = Date.parse("2026-12-17T09:00:00Z");
const DAY = 86_400_000;

const crm = app({
  id: "moreau.crm",
  name: "CRM",
  permissions: { "jobs.background": {} },
} as never);
const companies = table("companies", {
  row: z.object({
    id: z.string(),
    name: z.string().min(1),
    domain: z.string().nullable(),
    revenue: z.number().nullable(),
    since: z.date().nullable(),
  }),
  unique: [["name"]],
  history: true,
  customFields: true,
});
const contacts = table("contacts", {
  row: z.object({ id: z.string(), companyId: z.string() }),
  relations: { company: one("companies", { by: "companyId", onDelete: "restrict" }) },
});

const row = z.object({
  name: z.string().min(1).describe("Société"),
  domain: z.string().nullable(),
  revenue: z.number().nullable().describe("Montant (€)"),
  since: z.date().nullable().describe("Client depuis"),
});
const seen: string[] = [];
const load = importer(
  {
    name: "companies.import",
    description: "Imports companies.",
    access: "write",
    into: "companies",
    row,
    match: ["domain"],
  },
  async (given, ctx, { existing, custom, dryRun }) => {
    seen.push(given.name);
    if (given.name === "Banned") throw domainError("FORBIDDEN", "This company is banned.");
    if (given.name === "Outside") await ctx.kv.put("x", "1");
    if (dryRun) ctx.audit.record("tried", {});
    if (existing) await ctx.companies.patch(existing.id, { ...given, custom });
    else await ctx.companies.insert({ id: given.name.toLowerCase(), ...given, custom });
  },
);
const save = exporter({
  name: "companies.export",
  description: "Exports companies.",
  access: "read",
  from: "companies",
  filter: ["name", "since"],
  columns: { Name: "name", Revenue: "revenue", Since: "since" },
});
const contactsOut = exporter({
  name: "contacts.export",
  description: "Exports contacts.",
  access: "read",
  from: "contacts",
  columns: { Id: "id", Company: "company.name" },
});

class Crash extends Error {}

const cellsOf = async (file: Uint8Array) => {
  const all: unknown[][] = [];
  for await (const { cells } of readSheet(file)) all.push(cells);
  return all;
};

function serve(definitions: Branded[] = []) {
  let now = T;
  const sql = memorySqlite();
  AppDatabase.migrate(sql, [...tableSql(companies), ...tableSql(contacts)]);
  keepHistory(sql, { companies: {} });
  const db = new AppDatabase(sql);
  const runs = new WorkStore(sql);
  const files = new Map<string, unknown>();
  const store = new HostFake(
    {
      recording: "host-api/1",
      name: "files",
      description: "Files",
      now: new Date(T).toISOString(),
      app: { id: "moreau.crm", version: "0.0.0-test" },
      resources: [
        { kind: "blob", name: "main" },
        { kind: "kv", name: "main" },
      ],
    } as never,
    {
      fileUrl: (grant) => {
        const url = `https://files.test/${files.size + 1}`;
        files.set(url, grant);
        return url;
      },
    },
  );
  const state = { batches: 0, diesAt: 0 };
  const audit: { event: string; details: string }[] = [];
  const call = async (input: { op: string; args: any }): Promise<HostReply> => {
    const { op, args } = input;
    if (op === "audit.record") {
      audit.push(args);
      return { ok: true, result: {} } as never;
    }
    if (!op.startsWith("database.")) return store.call(input as never);
    if (op === "database.batch" && (state.batches += 1) === state.diesAt) throw new Crash();
    try {
      const result =
        op === "database.batch"
          ? db.batch(args, now)
          : op === "database.query"
            ? db.query(args)
            : db.run(args);
      return { ok: true, result } as never;
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      return { ok: false, error: error.error } as never;
    }
  };
  const nothing = () => {};
  const engine = new Engine({
    sources: [crm, companies, contacts, load, save, contactsOut, ...definitions],
    transport: { call: call as never },
    sinks: new Proxy({}, { get: () => nothing }) as never,
    now: () => new Date(now),
    queued: "host",
  });
  const ada = {
    person: { kind: "user" as const, id: "ada", levels: ["read", "write"] },
    requestId: "r",
  };
  const drain = async (): Promise<void> => {
    for (;;) {
      const due = runs.lease(now);
      if (due.length === 0) return;
      for (const leased of due) {
        const { id, attempt } = leased.run;
        try {
          await engine.advance(leased as never, {
            person: { kind: "job", id: leased.run.name, levels: [] },
            requestId: id,
          });
          runs.finish({ id, attempt }, { ok: true }, now);
        } catch (error) {
          if (error instanceof Crash) runs.reclaim([], now);
          else runs.finish({ id, attempt }, { ok: false, error: String(error) }, now);
        }
      }
    }
  };
  const run = (name: string, input: unknown): Promise<any> => engine.run(name, input, ada);
  return {
    state,
    audit,
    drain,
    run,
    sql: (text: string) =>
      sql.exec(text).rows.map((r) => r.map((v) => (typeof v === "bigint" ? Number(v) : v))),
    imports: (input: object) => run("companies.import", input),
    /** Sends a file and starts it; gives its id. */
    async begin(text: string, options: object = {}): Promise<string> {
      const { id } = await run("companies.import", { do: "upload", name: "clients.csv", text });
      await run("companies.import", { do: "start", id, ...options });
      return id;
    },
    status: (id: string) => run("companies.import", { do: "status", id }),
    async bytes(url: string): Promise<Uint8Array> {
      const { key } = files.get(url) as { key: string };
      const reply = await store.call({ op: "blob.get", resource: "main", args: { key } } as never);
      return Buffer.from((reply as any).result.body, "base64");
    },
    async file(url: string): Promise<string> {
      return Buffer.from(await this.bytes(url)).toString("utf8");
    },
    /** Sends an Excel file as a browser does; gives the id of the import. */
    async send(file: ReadableStream<Uint8Array>): Promise<string> {
      const bytes = Buffer.from(await new Response(file).arrayBuffer());
      const { id } = await run("companies.import", {
        ...{ do: "upload", name: "clients.xlsx", size: bytes.length },
      });
      const args = { key: `imports/${id}/source`, body: bytes.toString("base64") };
      const reply = await store.call({ op: "blob.put", resource: "main", args } as never);
      expect(reply).toMatchObject({ ok: true });
      return id;
    },
    async keys(): Promise<string[]> {
      const reply = await store.call({ op: "blob.list", resource: "main", args: {} } as never);
      return (reply as any).result.objects.map((o: { key: string }) => o.key);
    },
    at: (ms: number) => {
      now = ms;
    },
  };
}

const FILE = [
  "Société;Domain;Montant (€);Client depuis;Note",
  "Moreau;moreau.fr;1 234,56;31/12/2025;a",
  "Durand;durand.fr;;;b",
  "Banned;banned.fr;1;;c",
  "Lemaire;lemaire.fr;beaucoup;;d",
  "",
].join("\r\n");

const many = (n: number) =>
  [
    "name,domain,revenue,since",
    ...Array.from({ length: n }, (_, i) => `C${i},c${i}.fr,${i},`),
  ].join("\n");

describe("importer()", () => {
  it("reads a file as people have it, tries it, imports it and reports what was refused", async () => {
    const t = serve();
    const { id } = await t.imports({ do: "upload", name: "clients.csv", text: FILE });
    const read = await t.imports({ do: "read", id });
    expect(read.columns).toEqual([
      { title: "Société", samples: ["Moreau", "Durand", "Banned"], field: "name" },
      { title: "Domain", samples: ["moreau.fr", "durand.fr", "banned.fr"], field: "domain" },
      { title: "Montant (€)", samples: ["1 234,56", "1", "beaucoup"], field: "revenue" },
      { title: "Client depuis", samples: ["31/12/2025"], field: "since" },
      { title: "Note", samples: ["a", "b", "c"], field: null },
    ]);
    expect(read.questions).toEqual([]);

    await t.imports({ do: "start", id, dryRun: true });
    expect((await t.status(id)).state).toBe("running");
    await expect(t.imports({ do: "start", id })).rejects.toThrow("already");
    await t.drain();
    expect(await t.status(id)).toMatchObject({
      ...{ state: "tried", total: 4, done: 4, created: 2, refused: 2, canUndo: false },
    });
    expect(t.sql("SELECT count(*) FROM companies")).toEqual([[0]]);
    expect(t.audit).toEqual([]);

    await t.imports({ do: "start", id });
    await t.drain();
    const done = await t.status(id);
    expect(done).toMatchObject({ state: "done", created: 2, refused: 2, canUndo: true });
    expect(done.reasons).toEqual([
      { line: 4, reason: "This company is banned." },
      { line: 5, reason: `Montant (€): "beaucoup" is not a number.` },
    ]);
    expect(t.sql("SELECT id, revenue, since, createdBy FROM companies ORDER BY id")).toEqual([
      ["durand", null, null, "ada"],
      ["moreau", 1234.56, "2025-12-31T00:00:00.000Z", "ada"],
    ]);
    expect(await t.file(done.report)).toBe(
      "\ufeffSociété;Domain;Montant (€);Client depuis;Note;Line;Reason\r\n" +
        "Banned;banned.fr;1;;c;4;This company is banned.\r\n" +
        `Lemaire;lemaire.fr;beaucoup;;d;5;"Montant (€): ""beaucoup"" is not a number."\r\n`,
    );
    expect(t.audit.map((a) => a.event)).toEqual(["companies.import"]);
    await expect(t.imports({ do: "start", id })).rejects.toThrow("already");
    expect((await t.imports({ do: "list" })).imports).toHaveLength(1);
  });

  it("reads an Excel file, and gives the refused rows back in one", async () => {
    const t = serve();
    const since = new Date("2025-12-31T00:00:00Z");
    const id = await t.send(
      writeSheet([
        { name: "Notes", columns: ["Read me"], rows: [["Nothing here."]] },
        {
          name: "Clients",
          columns: ["Société", "Domain", "Montant (€)", "Client depuis"],
          rows: [
            ["Moreau", "moreau.fr", 1234.567, since],
            [],
            [75001, "paris.fr", "1 200,5", "2026-01-02"],
            ["Banned", "banned.fr", 1, since],
          ],
        },
      ]),
    );
    expect(await t.imports({ do: "read", id })).toMatchObject({
      sheets: ["Notes", "Clients"],
      columns: [{ title: "Read me", field: null }],
    });
    const { columns, questions } = await t.imports({ do: "read", id, sheet: "Clients" });
    expect(columns).toMatchObject([
      { samples: ["Moreau", "75001", "Banned"], field: "name" },
      { field: "domain" },
      { samples: ["1234.567", "1 200,5", "1"], field: "revenue" },
      { samples: ["2025-12-31", "2026-01-02", "2025-12-31"], field: "since" },
    ]);
    expect(questions).toEqual([]);
    await expect(t.imports({ do: "read", id, sheet: "Other" })).rejects.toThrow("`Clients`");

    await t.imports({ do: "start", id, sheet: "Clients" });
    await t.drain();
    const done = await t.status(id);
    expect(done).toMatchObject({ state: "done", total: 3, created: 2, refused: 1 });
    expect(done.reasons).toEqual([{ line: 5, reason: "This company is banned." }]);
    expect(t.sql("SELECT name, revenue, since FROM companies ORDER BY id")).toEqual([
      ["75001", 1200.5, "2026-01-02T00:00:00.000Z"],
      ["Moreau", 1234.567, "2025-12-31T00:00:00.000Z"],
    ]);
    expect(await cellsOf(await t.bytes(done.report))).toEqual([
      ["Société", "Domain", "Montant (€)", "Client depuis", "Line", "Reason"],
      ["Banned", "banned.fr", 1, since, 5, "This company is banned."],
    ]);
  });

  it("asks once when a date can be read in two ways", async () => {
    const t = serve();
    const text = "name;domain;since\nA;a.fr;01/02/2026\nB;b.fr;03/04/2026";
    const { id } = await t.imports({ do: "upload", text });
    const { questions } = await t.imports({ do: "read", id });
    expect(questions).toEqual([
      { field: "since", sample: "01/02/2026", answers: ["dayFirst", "monthFirst"] },
    ]);
    await expect(t.imports({ do: "start", id })).rejects.toThrow("formats");
    await t.imports({ do: "start", id, formats: { since: "dayFirst" } });
    await t.drain();
    expect(t.sql("SELECT since FROM companies ORDER BY id")).toEqual([
      ["2026-02-01T00:00:00.000Z"],
      ["2026-04-03T00:00:00.000Z"],
    ]);
  });

  it("finds the rows already there, in the table and higher in the file", async () => {
    const t = serve();
    await t.begin("name,domain\nA,a.fr\nB,b.fr\nA2,a.fr");
    await t.drain();
    expect(t.sql("SELECT id, name FROM companies ORDER BY id")).toEqual([
      ["a", "A2"],
      ["b", "B"],
    ]);
    const id = await t.begin('[{"name":"B3","domain":"b.fr","revenue":12.5}]');
    await t.drain();
    expect(await t.status(id)).toMatchObject({ created: 0, updated: 1 });
    expect(t.sql("SELECT name, revenue FROM companies WHERE id = 'b'")).toEqual([["B3", 12.5]]);
  });

  it("refuses the one row that the database refuses", async () => {
    const t = serve();
    // Two companies of one name: only the unique index says so.
    const lines = many(150).split("\n");
    lines[120] = "C3,other.fr,1,";
    const id = await t.begin(lines.join("\n"));
    await t.drain();
    const done = await t.status(id);
    expect(done).toMatchObject({ state: "done", created: 149, refused: 1 });
    expect(done.reasons[0].line).toBe(121);
    expect(done.reasons[0].reason).toContain("already has this");
  });

  it("goes on after a crash, whenever it comes, and writes no row twice", async () => {
    const count = serve();
    const first = count.state.batches;
    await count.begin(many(510));
    await count.drain();
    const batches = count.state.batches - first;
    expect(batches).toBeGreaterThan(8);
    for (let at = 3; at <= batches; at += 1) {
      const t = serve();
      const id = await t.begin(many(510));
      t.state.diesAt = at;
      await t.drain();
      expect(await t.status(id)).toMatchObject({ state: "done", done: 510, created: 510 });
      expect(t.sql("SELECT count(*) FROM _sf_history")).toEqual([[510]]);
    }
    // A whole import for each batch: slow on a busy machine.
  }, 30_000);

  it("does nothing outside in a try, and stops when it is cancelled", async () => {
    const t = serve();
    const id = await t.begin("name,domain\nOutside,o.fr", { dryRun: true });
    await t.drain();
    expect((await t.status(id)).reasons[0].reason).toContain("dryRun");
    const other = await t.begin(many(5));
    expect((await t.imports({ do: "cancel", id: other })).state).toBe("cancelled");
    await t.drain();
    expect((await t.status(other)).state).toBe("cancelled");
    expect(t.sql("SELECT count(*) FROM companies")).toEqual([[0]]);
  });

  it("fills the custom fields of the table, and exports them", async () => {
    const t = serve();
    t.sql(
      `INSERT INTO _sf_field (id, "table", label, type, options, fast, position, createdAt) VALUES ('cf_aaaaaaaa', 'companies', 'Région', 'choice', '["Nord","Sud"]', 0, 1, '')`,
    );
    const id = await t.begin("name,domain,region\nA,a.fr,nord\nB,b.fr,Est");
    await t.drain();
    expect((await t.status(id)).reasons).toEqual([
      { line: 3, reason: 'Région: "Est" is not one of Nord, Sud.' },
    ]);
    const { id: out } = await t.run("companies.export", { do: "start", delimiter: ";" });
    await t.drain();
    const { url } = await t.run("companies.export", { do: "status", id: out });
    expect(await t.file(url)).toBe("\ufeffName;Revenue;Since;Région\r\nA;;;Nord\r\n");
  });

  it("undoes an import, but for the rows changed or used since", async () => {
    const t = serve();
    await t.begin("name,domain,revenue\nOld,old.fr,1\nKept,kept.fr,1");
    await t.drain();
    const id = await t.begin(
      "name,domain,revenue\nOld,old.fr,2\nKept,kept.fr,2\nNew,new.fr,2\nUsed,used.fr,2",
    );
    await t.drain();
    t.sql(
      "INSERT INTO contacts (id, companyId, createdAt, updatedAt) VALUES ('1', 'used', '', '')",
    );
    t.sql("UPDATE _sf_history_now SET action = 'companies.edit'");
    t.sql("UPDATE companies SET revenue = 9 WHERE id = 'kept'");
    await t.imports({ do: "undo", id });
    await t.drain();
    expect(await t.status(id)).toMatchObject({ state: "undone", undone: 2, kept: 2 });
    expect(t.sql("SELECT id, revenue FROM companies ORDER BY id")).toEqual([
      ["kept", 9],
      ["old", 1],
      ["used", 2],
    ]);
    await expect(t.imports({ do: "undo", id })).rejects.toThrow("cannot be undone");
  });

  it("deletes the files after 30 days", async () => {
    const t = serve();
    await t.begin(FILE);
    await t.drain();
    expect((await t.keys()).length).toBeGreaterThan(2);
    t.at(T + 30 * DAY);
    await t.drain();
    expect(await t.keys()).toEqual([]);
    expect(t.sql("SELECT count(*) FROM _sf_transfer")).toEqual([[0]]);
  });
});

describe("exporter()", () => {
  it("writes the rows, the custom fields and those of a relation", async () => {
    const t = serve();
    await t.begin(many(1201));
    await t.drain();
    t.sql("INSERT INTO contacts (id, companyId, createdAt, updatedAt) VALUES ('=1', 'c7', '', '')");
    const { id } = await t.run("companies.export", { do: "start" });
    await t.drain();
    const done = await t.run("companies.export", { do: "status", id });
    expect(done).toMatchObject({ state: "done", rows: 1201 });
    const lines = (await t.file(done.url)).split("\r\n");
    expect(lines[0]).toBe("\ufeffName,Revenue,Since");
    expect(new Set(lines).size).toBe(1203);
    expect(t.audit.at(-1)).toMatchObject({ event: "companies.export" });

    const some = await t.run("companies.export", {
      ...{ do: "start", format: "jsonl", where: { name: { in: ["C1", "C2"] } } },
    });
    const sheet = await t.run("companies.export", {
      ...{ do: "start", format: "xlsx", where: { name: { in: ["C1", "C2"] } } },
    });
    const other = await t.run("contacts.export", { do: "start" });
    await t.drain();
    const { url } = await t.run("companies.export", { do: "status", id: some.id });
    expect((await t.file(url)).split("\n").toSorted()).toEqual([
      "",
      '{"Name":"C1","Revenue":1,"Since":null}',
      '{"Name":"C2","Revenue":2,"Since":null}',
    ]);
    const { url: third } = await t.run("companies.export", { do: "status", id: sheet.id });
    expect((await cellsOf(await t.bytes(third))).toSorted()).toEqual([
      ["C1", 1],
      ["C2", 2],
      ["Name", "Revenue", "Since"],
    ]);
    const { url: second } = await t.run("contacts.export", { do: "status", id: other.id });
    expect(await t.file(second)).toBe("\ufeffId,Company\r\n'=1,C7\r\n");
    await expect(
      t.run("companies.export", { do: "start", where: { domain: "a" } }),
    ).rejects.toThrow("cannot filter");
  });
});
