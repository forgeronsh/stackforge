import { expect, test } from "vitest";

import { action, app, event, handler, one, query, route, table, z } from "./index.ts";
import { testApp } from "./testing.ts";

const Post = z.object({
  id: z.string(),
  title: z.string(),
  published: z.boolean(),
  note: z.string(),
});
const Message = z.object({ id: z.string(), postId: z.string(), text: z.string() });

const posts = table("posts", {
  row: Post,
  search: { title: 1 },
  outside: { public: { read: { published: true }, columns: ["title"] } },
});
const drafts = table("drafts", {
  row: Post,
  search: { title: 1, note: 1 },
  outside: { public: { read: {}, columns: ["title"] } },
});
const messages = table("messages", {
  row: Message,
  relations: { post: one("posts", { by: "postId" }) },
  outside: { public: { insert: true } },
});
const received = event({ name: "message.received", payload: z.object({ id: z.string() }) });

const rateLimit = { per: "caller", max: 100, window: "1h" } as const;
const open = { access: "read", audience: "public", rateLimit, description: "Open." } as const;

/** Runs `code` as a visitor: what the test asks of the context. */
const probe = (code: (ctx: any) => unknown, more: object = {}) =>
  action({ name: "site.probe", input: z.object({}), ...open, ...more }, (_, ctx) => code(ctx));

const send = action(
  {
    name: "site.send",
    input: z.object({ postId: z.string(), text: z.string() }),
    emits: ["message.received"],
    ...open,
  },
  async ({ postId, text }, { messages, ids, events }) => {
    const message = await messages.insert({ id: ids.next("m"), postId, text });
    events.emit("message.received", { id: message.id });
  },
);
const closed = query(
  { name: "site.closed", description: "Members.", access: "read", input: z.object({}) },
  () => "in",
);
const feed = route(
  { name: "site.feed", method: "GET", path: "/feed", ...open },
  async (_, { posts }) => Response.json(await posts.list()),
);
const back = route(
  { name: "site.back", description: "Members.", method: "GET", path: "/back", access: "read" },
  () => new Response("in"),
);
const notified: unknown[] = [];
const notify = handler(
  { name: "notify", event: "message.received", mode: "queue" },
  async ({ id }: any, ctx: any) => {
    notified.push([ctx.person.kind, (await ctx.messages.get(id)).text]);
  },
);

const site = async (...more: any[]) => {
  const it = testApp({
    app: app({ id: "acme.site", name: "Site", modules: ["site"] }),
    definitions: [posts, drafts, messages, received, send, closed, feed, back, notify, ...more],
  });
  await it.seed(posts, { id: "p1", title: "Out", published: true, note: "ours" });
  await it.seed(posts, { id: "p2", title: "Kept", published: false, note: "ours" });
  return it;
};
const asked = async (code: (ctx: any) => unknown, more?: object) => {
  const op = probe(code, more);
  return (await site(op)).anyone().run(op, {});
};

test("what is not open does not exist for a visitor", async () => {
  const it = await site();
  await expect(it.anyone().run(closed, {})).rejects.toMatchObject({
    code: "NOT_FOUND",
    message: "No action or query named `site.closed`.",
  });
  expect((await it.anyone().fetch("/back")).status).toBe(404);
  expect(await it.run(closed, {})).toBe("in");
});

test("a visitor reads the open rows and columns, and nothing tells the others", async () => {
  const it = await site();
  const out = [{ id: "p1", title: "Out" }];
  expect(await (await it.anyone().fetch("/feed")).json()).toEqual(out);
  // The same route gives a member all of it.
  expect(await (await it.fetch("/feed")).json()).toHaveLength(2);

  expect(await asked(({ posts }) => posts.list())).toEqual(out);
  expect(await asked(({ posts }) => posts.count())).toBe(1);
  expect(await asked(({ posts }) => posts.find("p2"))).toBeNull();
  expect(await asked(({ posts }) => posts.count({ published: false }).catch(String))).toContain(
    "has no field `published`",
  );
  expect(await asked(({ posts }) => posts.search("kept"))).toEqual([]);
  expect(await asked(({ posts }) => posts.search("out"))).toMatchObject([{ row: out[0] }]);
  // A search that looks in a closed column would tell what it holds.
  expect(await asked(({ drafts }) => drafts.search("x").catch(String))).toContain("no search");
  for (const where of [{ note: "ours" }, { note: { contains: "o" } }, { OR: [{ note: "ours" }] }])
    await expect(asked(({ posts }) => posts.list({ where }))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  await expect(asked(({ posts }) => posts.list({ orderBy: { note: "asc" } }))).rejects.toThrow(
    "no field `note`",
  );
});

test("a visitor adds a row where the table says so, and writes nothing else", async () => {
  const it = await site();
  await it.anyone().run(send, { postId: "p1", text: "Hello" });
  expect(await it.rows(messages)).toMatchObject([{ text: "Hello" }]);
  // What comes after is the work of the app.
  expect(notified).toEqual([["none", "Hello"]]);

  const refused = [
    (ctx: any) => ctx.messages.list(),
    (ctx: any) => ctx.messages.insertMany([]),
    (ctx: any) => ctx.posts.insert({}),
    (ctx: any) => ctx.posts.patch("p1", { title: "x" }),
    (ctx: any) => ctx.posts.delete("p1"),
    (ctx: any) => ctx.posts.history("p1"),
    (ctx: any) => ctx.db.selectFrom("posts").selectAll().execute(),
    (ctx: any) => ctx.kv.get("x"),
    (ctx: any) => ctx.files.list(),
  ];
  for (const code of refused)
    await expect(asked(code)).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("`asApp` opens the rest to code that says why, and the audit keeps it", async () => {
  await expect(asked((ctx) => ctx.asApp.posts.count())).rejects.toMatchObject({ code: "INTERNAL" });
  const op = probe((ctx) => ctx.asApp.posts.count(), { asApp: "Count the posts." });
  const it = await site(op);
  expect(await it.anyone().run(op, {})).toBe(2);
  expect(it.records).toMatchObject([
    { event: "app.acts-as-itself", details: { reason: "Count the posts." } },
  ]);
  // A member too leaves their own rights there.
  expect(await it.run(op, {})).toBe(2);
  expect(it.records).toHaveLength(2);
});

test("`caller` says who came, `person` stays for members", async () => {
  const who = ({ caller, person }: any) => [caller.kind, caller.id, person.kind, person.id];
  const op = probe(who, { rateLimit: { per: "caller", max: 1, window: "1h" } });
  const it = await site(op);
  expect(await it.anyone().run(op, {})).toEqual(["anyone", "visitor_test", "none", "anonymous"]);
  expect(await it.run(op, {})).toEqual(["user", "p_test", "user", "p_test"]);
  await expect(it.anyone().run(op, {})).rejects.toMatchObject({ code: "RATE_LIMITED" });
});

test("a table opens rows with the columns they show", () => {
  const opening = (it: object) => () => table("t", { row: Post, outside: { public: it } });
  expect(opening({ read: {} })).toThrow("`read` with `columns`");
  expect(opening({ read: {}, columns: ["nope"] })).toThrow("opens `nope`");
});

test("the rights of a person do not hide what a table opens, nor what the app does itself", async () => {
  const notes = table(
    "notes",
    { row: Post, outside: { public: { read: { published: true }, columns: ["title"] } } },
    { read: ({ person }) => person.has("admin") },
  );
  const seen = probe(async ({ notes, asApp }) => [await notes.count(), await asApp.notes.count()], {
    asApp: "Count.",
  });
  const it = await site(notes, seen);
  await it.seed(notes, { id: "n1", title: "Out", published: true, note: "ours" });
  await it.seed(notes, { id: "n2", title: "Kept", published: false, note: "ours" });
  expect(await it.anyone().run(seen, {})).toEqual([1, 2]);
  expect(await it.as({ levels: ["read"] }).run(seen, {})).toEqual([0, 2]);
});

test("a guest has their own rows, and what is open to guests or to anyone", async () => {
  const orders = table("orders", {
    row: z.object({
      id: z.string(),
      who: z.string(),
      title: z.string(),
      postId: z.string().nullable(),
    }),
    relations: { post: one("posts", { by: "postId" }) },
    outside: { guests: { own: "who" } },
  });
  const guests = { audience: "guests" };
  const order = probe(
    ({ orders }) => orders.insert({ id: "o3", title: "New", who: "gst_b", postId: null }),
    guests,
  );
  const asGuest = async (code: (ctx: any) => unknown, more: object = guests) => {
    const op = probe(code, more);
    const it = await site(orders, op);
    await it.seed(orders, { id: "o1", who: "gst_a", title: "Mine", postId: null });
    await it.seed(orders, { id: "o2", who: "gst_b", title: "Theirs", postId: null });
    return { it, result: await it.guest("gst_a").run(op, {}) };
  };
  const mine = { id: "o1", who: "gst_a", title: "Mine", postId: null };
  expect((await asGuest(({ orders }) => orders.list())).result).toEqual([mine]);
  expect((await asGuest(({ orders }) => orders.find("o2"))).result).toBeNull();
  // Where the table says nothing of guests, they see what anyone does.
  expect((await asGuest(({ posts }) => posts.count())).result).toBe(1);
  expect((await asGuest(({ caller }) => [caller.kind, caller.id])).result).toEqual([
    "guest",
    "gst_a",
  ]);
  const { it } = await asGuest(({ orders }) => orders.patch("o1", { title: "Changed" }));
  expect(await it.rows(orders)).toMatchObject([{ title: "Changed" }, { title: "Theirs" }]);

  const refused: [string, (ctx: any) => unknown][] = [
    ["NOT_FOUND", ({ orders }) => orders.patch("o2", { title: "x" })],
    ["FORBIDDEN", ({ orders }) => orders.patch("o1", { who: "gst_b" })],
    ["FORBIDDEN", ({ orders }) => orders.delete("o1")],
    ["INVALID_INPUT", ({ orders }) => orders.list({ with: { post: true } })],
    ["FORBIDDEN", ({ messages }) => messages.list()],
    ["FORBIDDEN", (ctx) => ctx.db.selectFrom("orders").selectAll().execute()],
  ];
  for (const [code, run] of refused) await expect(asGuest(run)).rejects.toMatchObject({ code });

  // A new row is theirs, whatever the code says.
  const shop = await site(orders, order);
  await shop.guest("gst_a").run(order, {});
  expect(await shop.rows(orders)).toMatchObject([{ id: "o3", who: "gst_a" }]);
  await expect(shop.anyone().run(order, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(shop.guest().run(closed, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("a link opens one page to who holds it, with its parameters", async () => {
  const to = "/quotes/:id";
  const named = (name: string, code: (ctx: any) => unknown) =>
    probe(code, { name: `site.${name}`, asApp: "Links who asks." });
  const share = named("share", ({ asApp }) =>
    asApp.guests.link({ to, params: { id: "q1" }, for: "30 days" }),
  );
  const read = named("read", ({ caller }) => caller.link(to));
  const other = named("other", ({ caller }) => caller.link("/orders/:id"));
  const lacking = named("lacking", ({ asApp }) => asApp.guests.link({ to, for: "30 days" }));
  const long = named("long", ({ asApp }) => asApp.guests.link({ to: "/", for: "400 days" }));
  const it = testApp({
    app: app({
      id: "acme.site",
      name: "Site",
      modules: ["site"],
      guests: { signUp: "invited", keep: "12 months" },
      permissions: { "guests.sign-in": { level: "sensitive", why: "Quotes." } },
    }),
    definitions: [share, read, other, lacking, long],
  });
  const { url } = (await it.anyone().run(share, {})) as { url: string };
  expect(url).toMatch(/\/quotes\/q1#link=[\w-]{43}$/);
  expect(await it.anyone({ link: url }).run(read, {})).toEqual({ id: "q1" });
  for (const [who, op] of [
    [it.anyone(), read],
    [it.anyone({ link: `${url}x` }), read],
    [it.anyone({ link: url }), other],
  ] as const)
    await expect(who.run(op, {})).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  await expect(it.anyone().run(lacking, {})).rejects.toThrow("lacks `id`");
  await expect(it.anyone().run(long, {})).rejects.toThrow("366 days");
});
