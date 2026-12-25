/**
 * The text messages of an app on Forgeron Cloud, in workerd: from `sms.send` to what the provider
 * is asked, by the App Host's alarm; the month's limit, the countries, and the numbers people prove.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

const APP = "moreau.crm";
const NUMBER = "+33612345678";
const MINUTE = 60_000;
const account = {
  provider: "twilio",
  account: `AC${"0".repeat(32)}`,
  key: `SK${"0".repeat(32)}`,
  secret: "not-a-secret",
  sender: "Moreau",
};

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

let host = "";
let lea = "";
let count = 0;
const post = async <T>(path: string, body: unknown = null): Promise<T> => {
  const reply = await worker.fetch(`${path}?host=${host}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!reply.ok) throw new Error(`${path}: ${reply.status} ${await reply.text()}`);
  return (await reply.json()) as T;
};

interface Texts {
  used: number;
  kept: number;
  alarm: number | null;
  messages: { id: string; status: string; reason: string | null; number: string }[];
}
const call = async (op: string, args: unknown) =>
  (
    await post<{ result?: { status?: string; sms?: unknown } }>("/call", {
      op,
      resource: null,
      args,
      ctx: { request_id: "r1", ticket: "tkt" },
    })
  ).result;
const send = (id: string, to: unknown = NUMBER, more: object = {}) =>
  call("sms.send", { id, to, text: "We come at 9.", ...more });
const answer = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
/** What the provider was asked since the last time; it says `answers` next. */
const provider = async (...answers: unknown[]) =>
  (await post<{ method: string; body: string | null }[]>("/provider", answers)).map(
    ({ method, body }) =>
      body === null ? method : new URLSearchParams(body).get("To") + " " + textOf(body),
  );
const textOf = (body: string) => new URLSearchParams(body).get("Body");
const taken = answer(201, { sid: "SM1" });
const states = async () =>
  (await post<Texts>("/texts")).messages.map(({ status, reason }) => [status, reason]);
const connect = (limit = 500) => post("/sms", { account, prefixes: ["+33"], limit });

describe("the text messages of an app", () => {
  beforeEach(async () => {
    host = `sms${(count += 1)}/${APP}`;
    await post("/open", {
      recording: "host-api/1",
      name: "sms",
      description: "an app that writes",
      app: { id: APP, version: "1.0.0" },
      resources: [],
      grants: ["sms.send"],
      people: {},
      tickets: { tkt: { kind: "user", id: "usr_marie" } },
    });
    lea = await post("/phone", ["", "add"]);
    await provider(taken);
  });

  it("leave once, are erased, and are followed until they arrive", async () => {
    await connect();
    expect(await send("sms_1")).toEqual({ id: "sms_1", parts: 1, status: "queued" });
    await send("sms_1");
    await post("/pass", 0);
    expect(await provider(answer(200, { status: "sent" }))).toEqual([`${NUMBER} We come at 9.`]);
    expect(await post<Texts>("/texts")).toMatchObject({
      used: 1,
      kept: 0,
      messages: [{ status: "sent", number: "+33•••••••78" }],
    });
    await post("/pass", MINUTE);
    expect(await provider(answer(200, { status: "delivered" }))).toEqual(["GET"]);
    await post("/pass", 5 * MINUTE);
    expect(await call("sms.get", { id: "sms_1" })).toMatchObject({ sms: { status: "delivered" } });
    expect((await post<Texts>("/texts")).alarm).toBeNull();
    expect(await call("sms.get", { id: "sms_2" })).toEqual({ sms: null });
  });

  it("stop without an account, in a country not open, and at the month's limit", async () => {
    await send("sms_1");
    await post("/pass", 0);
    await connect(1);
    await send("sms_2", "+447700900000");
    await send("sms_3");
    await send("sms_4");
    await post("/pass", 0);
    expect((await states()).toReversed()).toEqual([
      ["failed", "not_connected"],
      ["failed", "country_closed"],
      ["sent", null],
      ["failed", "over_limit"],
    ]);
    expect(await provider(taken)).toHaveLength(1);
  });

  it("are tried again when the provider is down, not when it refuses", async () => {
    await connect();
    await provider(null, answer(400, { code: 21211 }));
    await send("sms_1");
    await post("/pass", 0);
    expect(await states()).toEqual([["queued", "unreachable"]]);
    await post("/pass", MINUTE);
    expect(await states()).toEqual([["failed", "Twilio 21211"]]);
    // Nothing was billed.
    expect((await post<Texts>("/texts")).used).toBe(0);
    expect(await post("/backup")).toBe(false);
  });

  it("wait while the app is paused, and never leave for a version that was stopped", async () => {
    const pause = (paused: boolean, mails: "send" | "hold") =>
      post("/pause", {
        paused: paused ? { since: "2026-01-01T00:00:00Z", message: "Paused." } : null,
        mails,
      });
    await connect();
    await provider(answer(500, {}), taken);
    await send("sms_1");
    await post("/pass", 0);
    await pause(true, "send");
    await post("/pass", MINUTE);
    expect((await post<Texts>("/texts")).alarm).toBeNull();
    expect(await provider(taken)).toHaveLength(1);
    await pause(false, "hold");
    await post("/pass", MINUTE);
    expect(await provider()).toEqual([]);
    expect(await states()).toEqual([["failed", "its version was stopped"]]);
  });

  it("reach a person at the number they proved, which the app never sees", async () => {
    expect(await send("sms_1", { person: lea })).toMatchObject({ status: "skipped" });
    expect(await post("/phone", [lea, "give", NUMBER])).toBe("not_connected");
    await connect();
    expect(await post("/phone", [lea, "give", "+447700900000"])).toBe("country_closed");
    expect(await post("/phone", [lea, "give", NUMBER])).toBeNull();
    const [sent] = await provider(taken);
    const code = /\d{6}/.exec(sent!.slice(NUMBER.length))![0];
    expect(await send("sms_1", { person: lea })).toMatchObject({ status: "skipped" });
    expect(await post("/phone", [lea, "prove", code === "000000" ? "1" : "000000"])).toBe(
      "wrong_code",
    );
    expect(await post("/phone", [lea, "prove", code])).toBeNull();
    expect(await post("/phone", [lea])).toBe("+33•••••••78");
    expect(await send("sms_1", { person: lea })).toMatchObject({ status: "queued" });
    await post("/pass", 0);
    expect(await provider(taken)).toEqual([`${NUMBER} We come at 9.`]);
    await post("/phone", [lea, "forget"]);
    expect(await send("sms_2", { person: lea })).toMatchObject({ status: "skipped" });
  });

  it("wait 15 minutes when a notification says the same", async () => {
    await connect();
    const message = { id: "msg_1", at: new Date().toISOString(), wait: true };
    expect(await send("sms_1", { person: lea }, { message })).toMatchObject({ status: "held" });
  });
});
