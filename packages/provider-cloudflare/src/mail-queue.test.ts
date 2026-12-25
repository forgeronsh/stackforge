/**
 * The mails an app sends on Forgeron Cloud, in workerd: from `email.send` to what Email Service is
 * given, by the App Host's alarm, with the service down, refusing, or an app that writes too much.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/mail-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const post = async <T>(host: string, path: string, body: unknown = null): Promise<T> => {
  const reply = await worker.fetch(`${path}?host=${host}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!reply.ok) throw new Error(`${path}: ${reply.status} ${await reply.text()}`);
  return (await reply.json()) as T;
};

const open = (host: string) =>
  post(host, "/open", {
    recording: "host-api/1",
    name: "mail",
    description: "an app that writes",
    app: { id: "moreau.crm", version: "1.0.0" },
    resources: [],
    grants: ["email.send"],
    people: { usr_jeanne: { email: "jeanne@moreau.fr", name: "Jeanne Moreau" } },
    tickets: { tkt: { kind: "user", id: "usr_marie" } },
  });

type Reply = { ok: boolean; result?: Record<string, unknown>; error?: Record<string, unknown> };
const send = (host: string, args: Record<string, unknown> = {}) =>
  post<Reply>(host, "/call", {
    op: "email.send",
    resource: null,
    args: { to: [{ email: "client@example.com" }], subject: "Quote", text: "Hello", ...args },
    ctx: { request_id: "r1", ticket: "tkt" },
  });

/** What `email.get` says of a mail. */
const state = async (host: string, id: unknown) => {
  const reply = await post<Reply>(host, "/call", {
    op: "email.get",
    resource: null,
    args: { id },
    ctx: { request_id: "r2", ticket: "tkt" },
  });
  return reply.result?.["mail"];
};

interface Queue {
  rows: { state: string; attempts: number; reason: string | null }[];
  parts: number;
  alarm: number | null;
}
const queue = (host: string) => post<Queue>(host, "/queue");
const pass = (host: string, minutes: number) => post(host, "/pass", minutes * 60_000);
/** What Email Service took since the last look, and what it answers from now on. */
const service = (failure: { code?: string; type?: "TypeError" } | null = null) =>
  post<Record<string, unknown>[]>("none", "/service", failure);

async function settled(host: string): Promise<Queue> {
  for (let i = 0; i < 100; i += 1) {
    const now = await queue(host);
    if (now.rows.length > 0 && now.rows.every((r) => r.state !== "queued")) return now;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the mails did not leave in 5 s");
}

describe("the mails of an app, in workerd", () => {
  it("leave by the alarm, from the app's own address, and keep no content", async () => {
    await open("acme/crm");
    await service();
    // 3 MB: more than a row of a Durable Object holds.
    const content = Buffer.alloc(3 * 1024 * 1024, 7).toString("base64");
    const reply = await send("acme/crm", {
      from_name: "Sales\r\nBcc: evil@example.com",
      cc: [{ person: "usr_jeanne" }],
      reply_to: { email: "sales@moreau.fr" },
      html: "<p>Hello</p>",
      attachments: [{ filename: "quote.pdf", content_type: "application/pdf", content }],
    });
    expect(reply).toMatchObject({ ok: true, result: { status: "queued" } });
    expect(await settled("acme/crm")).toMatchObject({
      rows: [{ state: "sent", attempts: 1 }],
      parts: 0,
    });
    expect(await state("acme/crm", reply.result?.["message_id"])).toMatchObject({
      status: "sent",
      recipients: [
        { email: "client@example.com", status: "sent" },
        { person: "usr_jeanne", status: "sent" },
      ],
    });
    expect(await service()).toEqual([
      {
        from: {
          email: "crm-acme@apps.forgeron.test",
          name: "Sales Bcc: evil@example.com (acme)",
        },
        to: ["client@example.com"],
        cc: [{ email: "jeanne@moreau.fr", name: "Jeanne Moreau" }],
        replyTo: "sales@moreau.fr",
        subject: "Quote",
        text: "Hello",
        html: "<p>Hello</p>",
        attachments: [
          {
            filename: "quote.pdf",
            type: "application/pdf",
            disposition: "attachment",
            content: { bytes: 3 * 1024 * 1024, last: 7 },
          },
        ],
      },
    ]);
  });

  it("are tried again while the service is down, and leave once", async () => {
    await open("acme/retry");
    await service({ code: "E_INTERNAL_SERVER_ERROR" });
    await send("acme/retry", { id: "eml_quote", idempotency_key: "quote-1" });
    await expect.poll(async () => (await queue("acme/retry")).rows[0]?.attempts).toBe(1);
    const waiting = await queue("acme/retry");
    expect(waiting.rows).toEqual([
      { state: "queued", attempts: 1, reason: "E_INTERNAL_SERVER_ERROR" },
    ]);
    expect(await state("acme/retry", "eml_quote")).toMatchObject({
      status: "delayed",
      recipients: [{ reason: "E_INTERNAL_SERVER_ERROR" }],
    });
    // The alarm rings for the next try, a minute later.
    expect((waiting.alarm ?? 0) - Date.now()).toBeGreaterThan(30_000);
    expect((waiting.alarm ?? 0) - Date.now()).toBeLessThan(61_000);
    await pass("acme/retry", 1);
    expect((await queue("acme/retry")).rows[0]).toMatchObject({ state: "queued", attempts: 2 });
    await service(null);
    // Not before it is due.
    await pass("acme/retry", 1);
    expect((await queue("acme/retry")).rows[0]).toMatchObject({ attempts: 2 });
    await pass("acme/retry", 5);
    expect((await queue("acme/retry")).rows[0]).toMatchObject({ state: "sent", attempts: 3 });
    expect(await service()).toHaveLength(1);
    expect(await state("acme/retry", "eml_quote")).toMatchObject({ status: "sent" });
    // The same key again sends nothing more.
    expect(await send("acme/retry", { idempotency_key: "quote-1" })).toMatchObject({
      result: { deduplicated: true },
    });
    await pass("acme/retry", 10);
    expect(await service()).toEqual([]);
  });

  it("are given up at once when they can never pass, and after a day otherwise", async () => {
    await open("acme/refused");
    await service({ code: "E_RECIPIENT_NOT_ALLOWED" });
    await send("acme/refused");
    expect(await settled("acme/refused")).toEqual({
      rows: [{ state: "failed", attempts: 1, reason: "E_RECIPIENT_NOT_ALLOWED" }],
      parts: 0,
      alarm: null,
    });
    await open("acme/down");
    await service({ code: "E_DELIVERY_FAILED" });
    await send("acme/down");
    for (let i = 0; i < 9; i += 1) await pass("acme/down", 720);
    expect((await queue("acme/down")).rows).toEqual([
      { state: "failed", attempts: 8, reason: "E_DELIVERY_FAILED" },
    ]);
    await service();
  });

  it("never leave again for an address that sent one back, whatever the app", async () => {
    await open("moreau/crm");
    await open("moreau/news");
    await service();
    await send("moreau/crm", { id: "eml_first", to: [{ email: "Gone@example.com" }] });
    await settled("moreau/crm");
    const back = { id: "eml_first", status: "bounced", reason: "550 5.1.1 User unknown" };
    await post("moreau/crm", "/news", back);
    expect(await state("moreau/crm", "eml_first")).toMatchObject({ status: "bounced" });
    await service();

    await send("moreau/news", {
      id: "eml_both",
      to: [{ email: "gone@example.com" }, { email: "here@example.com" }],
    });
    await settled("moreau/news");
    expect(await service()).toMatchObject([{ to: ["here@example.com"] }]);
    const both = await state("moreau/news", "eml_both");
    expect(both).toMatchObject({ recipients: [{ status: "blocked" }, { status: "sent" }] });
    await send("moreau/news", {
      id: "eml_none",
      to: [{ email: "gone@example.com" }],
      cc: [{ email: "here@example.com" }],
    });
    await expect
      .poll(() => state("moreau/news", "eml_none"))
      .toMatchObject({ recipients: [{ status: "blocked" }, { status: "failed" }] });
    expect(await service()).toEqual([]);

    // An admin sees why, and lets the apps write there again.
    const [blocked, done] = await post<[unknown[], boolean]>(
      "moreau/crm",
      "/unblock",
      "Gone@example.com",
    );
    expect(blocked).toMatchObject([
      { email: "gone@example.com", why: "bounced", reason: back.reason, app: "moreau.crm" },
    ]);
    expect(done).toBe(true);
    await send("moreau/news", { to: [{ email: "gone@example.com" }] });
    await expect.poll(() => service()).toMatchObject([{ to: ["gone@example.com"] }]);
  });

  it("stop at 500 recipients in 24 hours", async () => {
    await open("acme/many");
    const fifty = Array.from({ length: 50 }, (_, i) => ({ email: `c${i}@example.com` }));
    for (let i = 0; i < 10; i += 1)
      expect(await send("acme/many", { to: fifty })).toMatchObject({ ok: true });
    const refused = await send("acme/many", { idempotency_key: "late" });
    expect(refused).toMatchObject({ ok: false, error: { kind: "rate_limited" } });
    expect(refused.error?.["retry_after"]).toBeGreaterThan(86_000);
    // A refused mail is not remembered as sent: the same key passes the next day (a day is counted
    // by slots of 24 minutes).
    await pass("acme/many", 24 * 60 + 25);
    expect(await send("acme/many", { idempotency_key: "late" })).toMatchObject({
      ok: true,
      result: { deduplicated: false },
    });
    // Its mail leaves before the next test counts the ones that do.
    await settled("acme/many");
  });

  it("are in no backup: a restore sends nothing again", async () => {
    await open("acme/kept");
    await service();
    await send("acme/kept");
    await settled("acme/kept");
    expect(await service()).toHaveLength(1);
    expect(await post("acme/kept", "/backup")).toBe(false);
    await pass("acme/kept", 60);
    expect(await service()).toEqual([]);
  });

  it("wait while the app is paused, then for an admin when its version was replaced", async () => {
    await open("acme/paused");
    await service({ code: "E_INTERNAL_SERVER_ERROR" });
    await send("acme/paused");
    await expect.poll(async () => (await queue("acme/paused")).rows[0]?.attempts).toBe(1);
    await service(null);
    const pause = (paused: unknown, mails: string) =>
      post("acme/paused", "/pause", { paused, mails });
    await pause({ since: "2026-01-01T00:00:00Z", message: "Paused." }, "send");
    await pass("acme/paused", 60);
    expect(await queue("acme/paused")).toMatchObject({ rows: [{ state: "queued" }], alarm: null });
    await pause(null, "hold");
    await pass("acme/paused", 60);
    expect((await queue("acme/paused")).rows).toMatchObject([{ state: "held" }]);
    expect(await service()).toEqual([]);
    expect(await post("acme/paused", "/settle", "send")).toBe(1);
    expect((await settled("acme/paused")).rows).toMatchObject([{ state: "sent" }]);
    expect(await service()).toHaveLength(1);
  });

  it("stay in the host of an app that is in no Organization", async () => {
    await open("alone");
    expect(await send("alone")).toMatchObject({ result: { status: "captured" } });
    expect((await queue("alone")).rows).toEqual([]);
  });
});
