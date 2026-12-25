import { afterEach, describe, expect, it, vi } from "vitest";

import {
  action,
  app,
  csv,
  domainError,
  query,
  route,
  sse,
  table,
  z,
  type StackforgeError,
} from "./index.ts";
import { status, testApp } from "./testing.ts";
import { createWorker } from "./worker.ts";

const desk = app({
  id: "moreau.desk",
  name: "Desk",
  modules: ["deals"],
  permissions: {
    "network.fetch": { level: "sensitive", why: "Pays.", targets: ["pay.example"] },
  },
});

const deals = table("deals", {
  description: "Deals.",
  row: z.object({ id: z.string(), title: z.string(), cents: z.number() }),
});

const open = action(
  {
    name: "deals.open",
    description: "Opens a deal.",
    access: "write",
    input: z.object({ title: z.string() }),
  },
  async ({ title }, ctx) => {
    await (ctx as any).deals.insert({ id: ctx.ids.next("deal"), title, cents: 1 });
  },
);
const count = query(
  { name: "deals.count", description: "Counts.", access: "read", input: z.object({}) },
  (_, ctx) => (ctx as any).deals.count() as Promise<number>,
);

const exported = route(
  {
    name: "deals.export",
    description: "The deals as CSV.",
    method: "GET",
    path: "/deals.csv",
    access: "read",
    input: z.object({ min: z.coerce.number().default(0) }),
  },
  ({ input }, ctx) =>
    csv((ctx as any).deals.each({ where: { cents: { gte: input.min } }, orderBy: { id: "asc" } }), {
      filename: "affaires d'été.csv",
      columns: { title: "Deal", cents: "Amount" },
    }),
);

const text = route(
  {
    name: "deals.text",
    description: "One deal.",
    method: "GET",
    path: "/deals/:id.txt",
    access: "read",
  },
  async ({ params }, ctx) => {
    const deal = await (ctx as any).deals.find(params.id);
    if (deal === null) throw domainError("NOT_FOUND", "No such deal.");
    return new Response(deal.title, { headers: { "cache-control": "private, max-age=60" } });
  },
);

const receive = route(
  {
    name: "deals.receive",
    description: "Keeps what is sent.",
    method: "POST",
    path: "/deals",
    access: "write",
  },
  async ({ request }, ctx) => {
    const title = await request.text();
    await (ctx as any).deals.insert({ id: "d_raw", title, cents: title.length });
    return new Response(null, { status: 201, headers: { location: "/deals/d_raw.txt" } });
  },
);

const talk = route(
  {
    name: "deals.talk",
    description: "Says things.",
    method: "POST",
    path: "/talk",
    access: "read",
    input: z.object({ how: z.enum(["well", "writes", "refused", "broken"]) }),
  },
  ({ input }, ctx) =>
    sse(async (send) => {
      await send("two\nlines");
      await send({ n: await ctx.call(count, {}) }, { event: "count", id: "1" });
      if (input.how === "writes") await (ctx as any).deals.insert({ id: "x", title: "", cents: 0 });
      if (input.how === "refused") throw domainError("CONFLICT", "Not now.");
      if (input.how === "broken") throw new Error("secret");
      await ctx.call(open, { title: "from the stream" });
      await send({ n: await ctx.call(count, {}) }, { event: "count" });
    }),
);

const page = route(
  { name: "deals.print", description: "To print.", method: "GET", path: "/print", access: "read" },
  () => new Response("<h1>Hi</h1>", { headers: { "content-type": "text/html" } }),
);

const definitions = [deals, open, count, exported, text, receive, talk, page];
const start = () => testApp({ app: desk, definitions });
const said = (how: string) => ({ method: "POST", body: JSON.stringify({ how }) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("route()", () => {
  it("gives a file, row by row", async () => {
    const t = start();
    await t.seed(deals, { id: "a", title: "=1+1", cents: -5 });
    await t.seed(deals, { id: "b", title: 'Say "hi", all', cents: 10 });
    const all = await t.fetch("/deals.csv?min=-10");
    expect(all.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(all.headers.get("content-disposition")).toBe(
      "attachment; filename=\"affaires d__t_.csv\"; filename*=UTF-8''affaires%20d'%C3%A9t%C3%A9.csv",
    );
    expect(all.headers.get("cache-control")).toBe("no-store");
    expect(await all.text()).toBe('Deal,Amount\r\n\'=1+1,-5\r\n"Say ""hi"", all",10\r\n');
    const some = await (await t.fetch("/deals.csv")).text();
    expect(some).not.toContain("1+1");
  });

  it("checks the access, the input, the method and the path", async () => {
    const t = start();
    const codeOf = async (response: Response) => [
      response.status,
      ((await response.json()) as { error: StackforgeError }).error.code,
    ];
    const reader = t.as({ levels: ["read"] });
    expect(await codeOf(await reader.fetch("/deals", { method: "POST", body: "x" }))).toEqual([
      403,
      "FORBIDDEN",
    ]);
    expect(await codeOf(await t.fetch("/deals.csv?min=lots"))).toEqual([400, "INVALID_INPUT"]);
    expect(await codeOf(await t.fetch("/deals.csv", { method: "POST" }))).toEqual([
      405,
      "METHOD_NOT_ALLOWED",
    ]);
    expect(await codeOf(await t.fetch("/nothing"))).toEqual([404, "NOT_FOUND"]);
    expect(await codeOf(await t.fetch("/deals/zz.txt"))).toEqual([404, "NOT_FOUND"]);
  });

  it("reads the raw body and saves its writes before it answers", async () => {
    const t = start();
    const sent = await t.fetch("/deals", { method: "POST", body: "Toiture" });
    expect(sent.status).toBe(201);
    const read = await t.fetch(sent.headers.get("location")!);
    expect(await read.text()).toBe("Toiture");
    expect(read.headers.get("cache-control")).toBe("private, max-age=60");
    const head = await t.fetch("/deals/d_raw.txt", { method: "HEAD" });
    expect([head.status, await head.text()]).toEqual([200, ""]);
  });

  it("takes a form as its input", async () => {
    const body = new URLSearchParams({ how: "refused" });
    expect((await start().fetch("/talk", { method: "POST", body })).status).toBe(200);
  });

  it("streams, and writes through its actions", async () => {
    const t = start();
    const response = await t.fetch("/talk", said("well"));
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toBe(
      'data: two\ndata: lines\n\nevent: count\nid: 1\ndata: {"n":0}\n\nevent: count\ndata: {"n":1}\n\n',
    );
    expect(await t.rows(deals)).toHaveLength(1);
  });

  it("refuses the writes a stream would lose, and hides what broke", async () => {
    const t = start();
    const writes = await (await t.fetch("/talk", said("writes"))).text();
    expect(writes).toContain('event: error\ndata: {"code":"FORBIDDEN","message":"The response has');
    const refused = await (await t.fetch("/talk", said("refused"))).text();
    expect(refused).toContain('{"code":"CONFLICT","message":"Not now."}');
    const told = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = await (await t.fetch("/talk", said("broken"))).text();
    expect(broken).toContain('{"code":"INTERNAL","message":"Internal error."}');
    expect(told).toHaveBeenCalledOnce();
    expect(await t.rows(deals)).toHaveLength(0);
  });

  it("stops the code when the reader leaves", async () => {
    let left: unknown;
    let after = 0;
    const endless = sse(async (send, signal) => {
      signal.addEventListener("abort", () => (left = signal.reason));
      for (;;) {
        await send("again");
        after += 1;
      }
    });
    const reader = endless.body!.getReader();
    await reader.read();
    await reader.cancel("bye");
    await new Promise((done) => setTimeout(done, 20));
    expect(left).toBe("bye");
    expect(after).toBeLessThan(3);
  });

  it("keeps a page written by hand away from the session", async () => {
    const html = await start().fetch("/print");
    expect(html.headers.get("content-security-policy")).toMatch(/^sandbox (?!.*same-origin)/);
    expect(html.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("never does twice what an action of its own did", async () => {
    let runs = 0;
    const twice = route(
      {
        name: "deals.twice",
        description: "Writes after an action.",
        method: "POST",
        path: "/twice",
        access: "write",
      },
      async (_, ctx) => {
        runs += 1;
        const [row] = await (ctx as any).deals.list();
        await ctx.call(open, { title: "own" });
        await (ctx as any).deals.update({ ...row, cents: 2 });
        return new Response("done");
      },
    );
    const t = testApp({ app: desk, definitions: [...definitions, twice] });
    await t.seed(deals, { id: "a" });
    expect((await t.fetch("/twice", { method: "POST" })).status).toBe(409);
    expect(runs).toBe(1);
  });

  it("passes on what another service answers", async () => {
    const t = testApp({
      app: desk,
      definitions: [
        route(
          {
            name: "deals.proxy",
            description: "Asks another service.",
            method: "GET",
            path: "/proxy",
            access: "read",
          },
          (_, ctx) => ctx.http.fetch("https://pay.example/logo"),
        ),
      ],
      http: { "pay.example/logo": status(418) },
    });
    expect((await t.fetch("/proxy")).status).toBe(418);
  });

  it("is served by the app's server, with the log of its stream", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const calls: { op: string; args: any }[] = [];
    const noisy = route(
      {
        name: "deals.noisy",
        description: "Logs late.",
        method: "GET",
        path: "/noisy",
        access: "read",
      },
      (_, { logger }) =>
        sse(async (send) => {
          await send("a");
          logger.info("late");
        }),
    );
    const worker = createWorker({
      definitions: [desk, noisy],
      connect: () => ({
        call: async (call) => {
          calls.push(call);
          return { ok: true, result: null };
        },
      }),
    });
    const response = await worker.fetch(new Request("http://app/noisy"), { dev: true });
    expect(calls).toHaveLength(0);
    expect(await response.text()).toBe("data: a\n\n");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.args.lines[0].message).toBe("late");
    expect((await worker.fetch(new Request("http://app/none"), { dev: true })).status).toBe(404);
  });
});
