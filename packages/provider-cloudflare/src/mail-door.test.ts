/**
 * The mails that come for the apps, and what becomes of those that left, from Email Service's call
 * of the platform Worker to the app's trigger: in workerd, with an app installed as sealed.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readMail } from "@stackforge/host-core/mail-read";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { startMailServer, type MailServer } from "../test/mail-server.ts";
import { cloudflareAuth, newsOf } from "./mail-provider.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app that keeps what it received, answers it, and keeps what came back. */
const APP = `
import { app, on, query, trigger, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const helpdesk = app({
  id: "local.helpdesk",
  name: "Helpdesk",
  modules: ["tickets"],
  permissions: {
    "email.send": { level: "sensitive", why: "Answer." },
    "email.receive": { level: "sensitive", why: "Open a ticket for each mail." },
  },
});

const keep = async (kv, key, value) =>
  kv.put(key, JSON.stringify([...JSON.parse((await kv.get(key)) ?? "[]"), value]));

export const support = trigger(
  { name: "support", on: on.mail({ address: "support" }) },
  async ({ data }, { kv, email }) => {
    await keep(kv, "mails", {
      from: data.from, person: data.person, verified: data.verified, subject: data.subject,
      reply: data.reply, thread: data.thread, files: data.attachments.map((f) => [f.filename, f.size]),
    });
    if (data.thread === undefined)
      await email.reply(data, { text: "We look at it.", thread: "ticket_1" });
  },
);

export const back = trigger(
  { name: "back", on: on.mailStatus({ status: "bounced" }) },
  async ({ data }, { kv }) => keep(kv, "back", [data.recipient.email, data.reason]),
);

export const seen = query(
  { name: "tickets.seen", description: "What came.", access: "read",
    input: z.object({ key: z.string() }), output: z.any() },
  async ({ key }, { kv }) => JSON.parse((await kv.get(key)) ?? "[]"),
);
`;

const LONG = "communautedescommunesduvaldordogne";
let worker: Workerd;
let server: MailServer;

const org = async (handle: string, method: string, ...args: unknown[]) => {
  const reply = await worker.fetch(`/__test/org?org=${handle}`, {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

const at = (url: string, init: RequestInit & { cookie?: string } = {}) =>
  worker.fetch("/", {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      "x-test-url": url,
      ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
    },
  });

/** An app cookie of an admin, by Organization. */
const cookies: Record<string, string> = {};

async function install(handle: string, worker_: string) {
  await org(handle, "configureOrganization", { handle, root: trustRoot(handle) });
  const admin = (await org(handle, "addPerson", { name: "Ada", email: "ada@acme.test" })) as string;
  await org(handle, "addToTeam", admin, "admin");
  const { files } = await sealedBundle({
    org: handle,
    app: "local.helpdesk",
    version: "1.0.0",
    migrations: [],
    worker: worker_,
    resources: { kv: {} },
    permissions: {
      "email.send": { level: "sensitive", why: "Answer." },
      "email.receive": { level: "sensitive", why: "Open a ticket for each mail." },
    },
    mail: {
      support: { module: "tickets", on: "received", address: "support" },
      back: { module: "tickets", on: "status", status: ["bounced"] },
    },
  });
  const reply = await worker.fetch(`/__test/install?org=${handle}`, {
    method: "POST",
    body: JSON.stringify({ files }),
  });
  expect(await reply.json()).toMatchObject({ ok: true, outcome: "live" });
  const { token } = (await org(handle, "startSession", admin, "passkey")) as { token: string };
  const handed = await at(`https://${handle}.forgeron.test/?app=helpdesk`, {
    cookie: `__Host-sf_org=${token}`,
  });
  const traded = await at(handed.headers.get("location") ?? "");
  cookies[handle] = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

beforeAll(async () => {
  server = await startMailServer();
  worker = await startWorkerd({
    authority: server.certificate,
    entry: fileURLToPath(new URL("../test/platform-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_CONTROL: "ControlObject",
      SF_TEST_BUCKET: "CodeBucket",
    },
    text: {
      SF_DOMAIN: "forgeron.test",
      SF_APP_MAIL_DOMAIN: "mail.test",
      SF_BACKUP_KEY: btoa("k".repeat(32)),
    },
    loaders: ["SF_LOADER"],
    entrypoints: { SF_APP_TAIL: "AppLogTail" },
  });
  const code = JSON.parse(await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP })) as {
    modules: Record<string, string>;
  };
  for (const handle of ["acme", LONG]) await install(handle, code.modules["app.js"] ?? "");
}, 90_000);

afterAll(async () => {
  await worker?.dispose();
  await server?.close();
});

const seen = async (handle: string, key: string) => {
  const reply = await at(`https://helpdesk-${handle}.forgeron.test/api/tickets.seen`, {
    method: "POST",
    cookie: cookies[handle] ?? "",
    headers: {
      "content-type": "application/json",
      origin: `https://helpdesk-${handle}.forgeron.test`,
    },
    body: JSON.stringify({ key }),
  });
  return ((await reply.json()) as { result?: unknown }).result;
};

/** What the sender's server hears of this mail. */
const deliver = async (to: string, lines: string[], domain = "acme.test") => {
  const raw = [
    `Authentication-Results: mx.cloudflare.net; dkim=pass header.d=${domain}; dmarc=pass header.from=${domain}`,
    ...lines,
  ].join("\r\n");
  const query = new URLSearchParams({ to, from: `someone@${domain}` });
  return (await worker.fetch(`/__test/mail?${query}`, { method: "POST", body: raw })).json();
};

interface Sent {
  from: { email: string };
  replyTo?: { email: string } | string;
  headers?: Record<string, string>;
}
const sent: Sent[] = [];
/** The mails the apps sent from the address of this Organization, once there are `n`. */
const answers = async (handle: string, n: number) => {
  await expect
    .poll(
      async () => {
        sent.push(...((await (await worker.fetch("/__test/sent")).json()) as Sent[]));
        return sent.filter((m) => m.from.email.includes(handle)).length;
      },
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(n);
  return sent.filter((m) => m.from.email.includes(handle));
};
const addressOfReply = ({ replyTo }: Sent) =>
  (typeof replyTo === "string" ? replyTo : replyTo?.email) ?? "";

const FIRST = [
  "From: Ada <Ada@acme.test>",
  "To: support.helpdesk-acme@mail.test",
  "Subject: Printer",
  "Message-ID: <a1@acme.test>",
  "",
  "It is on fire.",
];

describe("a mail that comes", () => {
  it("starts the trigger of its address, and the answer to its answer the same thread", async () => {
    expect(await deliver("Support.Helpdesk-Acme@mail.test", FIRST)).toBe("250 accepted");
    // The sender's server did not hear, and says it again.
    expect(await deliver("support.helpdesk-acme@mail.test", FIRST)).toBe("250 accepted");
    const [answer] = await answers("helpdesk-acme", 1);
    expect(answer).toMatchObject({
      from: { email: "support.helpdesk-acme@mail.test" },
      headers: { "In-Reply-To": "<a1@acme.test>", "Auto-Submitted": "auto-replied" },
    });
    const to = addressOfReply(answer!);
    expect(to).toMatch(/^r-[a-z0-9]{20}\.helpdesk-acme@mail\.test$/);
    const second = [
      "From: ada@acme.test",
      "Subject: Re: Printer",
      "Message-ID: <a2@acme.test>",
      "",
      "Thanks!",
      "",
      "> We look at it.",
    ];
    expect(await deliver(to, second)).toBe("250 accepted");
    await expect
      .poll(() => seen("acme", "mails"), { timeout: 10_000 })
      .toEqual([
        {
          from: { email: "Ada@acme.test", name: "Ada" },
          person: expect.stringMatching(/^per_/),
          verified: true,
          subject: "Printer",
          reply: "It is on fire.",
          files: [],
        },
        expect.objectContaining({ reply: "Thanks!", thread: "ticket_1" }),
      ]);
  });

  it("is refused for good where nobody reads", async () => {
    const no = "550 There is no such address.";
    const hears: Record<string, unknown> = {};
    const wrong = [
      "sales.helpdesk-acme@mail.test",
      "support.crm-acme@mail.test",
      "helpdesk-acme@mail.test",
      "support.helpdesk-acme@elsewhere.test",
      "support.x_0000000000000000@mail.test",
      "nobody",
    ];
    for (const to of wrong) hears[to] = await deliver(to, FIRST);
    expect(hears).toEqual(Object.fromEntries(wrong.map((to) => [to, no])));
    expect(
      await deliver("support.helpdesk-acme@mail.test", ["Subject: From nobody", "", "Hi"]),
    ).toBe("550 This mail is unreadable.");
  });

  it("reaches an app whose name is too long for an address, answers too", async () => {
    const mail = ["From: ada@acme.test", "Message-ID: <l1@acme.test>", "", "Hello"];
    expect(await deliver(`support.helpdesk-${LONG}@mail.test`, mail)).toBe("250 accepted");
    const [answer] = await answers(LONG, 1);
    const to = addressOfReply(answer!);
    expect(to).toMatch(/^r-[a-z0-9]{20}\.x_[0-9a-f]{16}@mail\.test$/);
    expect(
      await deliver(to, ["From: ada@acme.test", "Message-ID: <l2@acme.test>", "", "Again"]),
    ).toBe("250 accepted");
  });
});

describe("what the provider says of a mail that left", () => {
  const event = (messageId: string, type = "bounced") => ({
    type: `cf.email.sending.message.${type}`,
    payload: {
      eventId: "e1",
      messageId,
      sender: "support.helpdesk-acme@mail.test",
      recipient: "ada@acme.test",
      terminal: true,
      delivery: { status: "bounced", smtpResponse: "550 5.1.1 User unknown" },
      bounce: { type: "hard", reason: "550 5.1.1 User unknown" },
    },
  });
  const hear = async (body: unknown) =>
    (
      await worker.fetch("/__test/mail-events", { method: "POST", body: JSON.stringify(body) })
    ).json();

  it("starts the trigger of its status; one of an unknown mail comes back", async () => {
    await answers("helpdesk-acme", 1);
    // The first mail of this worker, whoever wrote it, is `m1`.
    expect(await hear(event("m1"))).toBe("ack");
    expect(await hear(event("m1"))).toBe("ack");
    expect(await hear(event("unknown"))).toBe("retry");
    expect(await hear({ type: "cf.email.sending.message.opened" })).toBe("ack");
    await expect
      .poll(() => seen("acme", "back"), { timeout: 10_000 })
      .toEqual([["ada@acme.test", "550 5.1.1 User unknown"]]);
  });

  it("is read by its type", () => {
    const status = (type: string, payload: object = {}) =>
      newsOf({ type: `cf.email.sending.message.${type}`, payload })?.status;
    expect(status("delivered")).toBe("delivered");
    expect(status("deferred")).toBe("delayed");
    expect(status("bounced", { bounce: { type: "soft" } })).toBe("failed");
    expect(status("rejected", { rejection: { reason: "suppressed" } })).toBe("blocked");
    expect(status("failed")).toBe("failed");
    expect(status("complained")).toBe("complained");
    expect(newsOf({ type: "cf.r2.bucket.created" })).toBeNull();
  });
});

describe("an Organization's own mail server", () => {
  const account = (over: object = {}) => ({
    email: "help@acme.test",
    host: "localhost",
    port: server.port,
    user: "apps@acme.test",
    password: "right",
    ...over,
  });
  const use = (sender: object | null) =>
    org("acme", "setMailSender", "helpdesk", sender, "@ada") as Promise<boolean>;
  const test = (to: string) => org("acme", "testMail", "helpdesk", to);
  const write = (from: string, id: string) =>
    deliver("support.helpdesk-acme@mail.test", [`From: ${from}`, `Message-ID: <${id}>`, "", "Hi"]);

  it("sends the mails of the app, whose answers still come back to it", async () => {
    expect(await use(account())).toBe(true);
    expect(await org("acme", "mailSender", "helpdesk")).toEqual({
      email: "help@acme.test",
      host: "localhost",
      port: server.port,
      user: "apps@acme.test",
    });
    expect(await write("lea@client.test", "s1@client.test")).toBe("250 accepted");
    await expect.poll(() => server.mails.length, { timeout: 10_000 }).toBe(1);
    const { from, to, raw } = server.mails[0]!;
    expect([from, to]).toEqual(["help@acme.test", ["lea@client.test"]]);
    const mail = await readMail(new TextEncoder().encode(raw), "x", null, () => ({
      spf: "none",
      dkim: "none",
      dmarc: "none",
    }));
    expect(mail).toMatchObject({
      from: { email: "help@acme.test" },
      replyTo: { email: expect.stringMatching(/^r-[a-z0-9]{20}\.helpdesk-acme@mail\.test$/) },
      text: "We look at it.",
      headers: { "in-reply-to": "<s1@client.test>" },
    });
  });

  it("says of an address that it does not exist: no app writes there again", async () => {
    expect(await write("gone@client.test", "s2@client.test")).toBe("250 accepted");
    await expect
      .poll(() => seen("acme", "back"), { timeout: 10_000 })
      .toContainEqual(["gone@client.test", "550 5.1.1 No such user"]);
    expect(await org("acme", "blockedMail", ["gone@client.test"])).toEqual(["gone@client.test"]);
    expect(await test("gone@client.test")).toMatchObject({ sent: false, step: "recipient" });
  });

  it("is tried by an admin, who hears what stops it", async () => {
    const from = "help@acme.test";
    expect(await test("lea@client.test")).toEqual({ from, sent: true, step: null, reason: null });
    await use(account({ password: "wrong" }));
    expect(await test("lea@client.test")).toEqual({
      from,
      sent: false,
      step: "account",
      reason: "535 5.7.8 Wrong password",
    });
    await use(account({ email: "ceo@acme.test" }));
    expect(await test("lea@client.test")).toMatchObject({ step: "sender" });
    server.encrypts = false;
    await use(account());
    expect(await test("lea@client.test")).toMatchObject({ step: "tls" });
    server.encrypts = true;
    await use(account({ port: 1 }));
    expect(await test("lea@client.test")).toMatchObject({ sent: false, step: "connect" });
    // Nothing but the greetings went in clear.
    expect(server.clear.join("\n")).not.toMatch(/AUTH|MAIL|apps@/);
  });

  it("is left for the platform's address, which writes to nobody outside for a test", async () => {
    expect(await use(null)).toBe(true);
    expect(await org("acme", "secretsSet", "local.helpdesk", "")).toEqual({});
    expect(await test("lea@client.test")).toMatchObject({ from: null, sent: false });
    // An earlier mail came back from it.
    await org("acme", "unblockMail", "ada@acme.test");
    expect(await test("ada@acme.test")).toMatchObject({
      from: "helpdesk-acme@mail.test",
      sent: true,
    });
  });
});

describe("what Cloudflare found of the sender", () => {
  const from = { email: "Lea@Example.com" };
  const auth = (...values: string[]) =>
    cloudflareAuth(
      values.map((value) => ({ key: "authentication-results", value })),
      from,
    );

  it("is read in its own line, the first", () => {
    expect(
      auth(
        "mx.cloudflare.net; dkim=fail header.d=a.test; dkim=pass (good) header.d=example.com; dmarc=pass header.from=example.com policy.dmarc=none; spf=softfail smtp.mailfrom=x",
        "mx.cloudflare.net; spf=pass",
      ),
    ).toEqual({ spf: "softfail", dkim: "pass", dmarc: "pass" });
  });

  it("is not what the mail says of itself, nor of another domain", () => {
    const none = { spf: "none", dkim: "none", dmarc: "none" };
    expect(auth()).toEqual(none);
    expect(
      auth("evil.test; dmarc=pass header.from=example.com", "mx.cloudflare.net; dmarc=pass"),
    ).toEqual(none);
    expect(auth("mx.cloudflare.net; dmarc=pass header.from=evil.test").dmarc).toBe("fail");
  });
});
