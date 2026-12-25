/**
 * What an app posts in its chat channels on Forgeron Cloud, in workerd: from `chat.send` to what
 * Slack or Teams is given, by the App Host's alarm, with a tool that is down or refuses.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

const SLACK = "https://hooks.slack.com/services/T0/B0/x";
const TEAMS = "https://default0.d1.environment.api.powerplatform.com/powerautomate/x?sig=x";
const APP = "moreau.crm";
const DAY = 86_400_000;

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

interface Chats {
  log: { id: string; channel: string; status: string; attempts: number; reason: string | null }[];
  kept: number;
  alarm: number | null;
}
interface Posted {
  address: string;
  body: { text?: string; attachments?: unknown[] };
}

let host = "";
let count = 0;
const send = (channel: string, text: string, id?: string) =>
  post<{ ok: boolean; result?: unknown; error?: unknown }>(host, "/call", {
    op: "chat.send",
    resource: null,
    args: { channel, text, ...(id === undefined ? {} : { id }) },
    ctx: { request_id: "r1", ticket: "tkt" },
  });
const connect = (channel: string, address: string) => post(host, "/connect", { channel, address });
/** What the tools got since the last time; they answer `answers` to the next messages. */
const tools = (...answers: unknown[]) =>
  post<Posted[]>(host, "/tools", answers.length === 0 ? [{ posted: true }] : answers);
const states = async () =>
  (await post<Chats>(host, "/chats")).log.map(({ status, reason }) => [status, reason]);
const refuses = (retry: boolean, reason: string, after: number | null = null) => ({
  posted: false,
  retry,
  after,
  reason,
});

describe("the chat channels of an app", () => {
  beforeEach(async () => {
    host = `chat${(count += 1)}/${APP}`;
    await post(host, "/open", {
      recording: "host-api/1",
      name: "chat",
      description: "an app that posts",
      app: { id: APP, version: "1.0.0" },
      resources: [],
      grants: ["chat.send"],
      people: {},
      tickets: { tkt: { kind: "user", id: "usr_marie" } },
    });
    await tools();
  });

  it("keeps the messages of a paused app, and drops those of a version that was stopped", async () => {
    const pause = (paused: boolean, mails: "send" | "hold") =>
      post(host, "/pause", {
        paused: paused ? { since: "2026-01-01T00:00:00Z", message: "Paused." } : null,
        mails,
      });
    const alarm = async () => (await post<Chats>(host, "/chats")).alarm;
    await connect("sales", SLACK);
    await tools(refuses(true, "down", 60));
    await send("sales", "Won");
    await post(host, "/pass", 0);
    expect(await alarm()).not.toBeNull();
    await pause(true, "send");
    expect(await alarm()).toBeNull();
    await post(host, "/pass", 61_000);
    expect(await tools()).toHaveLength(1);
    await pause(false, "send");
    await post(host, "/pass", 0);
    expect(await states()).toEqual([["sent", null]]);

    await tools(refuses(true, "down", 60));
    await send("sales", "Lost");
    await post(host, "/pass", 1000);
    await pause(true, "send");
    await pause(false, "hold");
    expect(await alarm()).toBeNull();
    expect(await states()).toEqual([
      ["sent", null],
      ["failed", "its version was stopped"],
    ]);
  });

  it("posts each message once, one a second in a channel, and erases its text", async () => {
    await connect("sales", SLACK);
    await connect("stock", TEAMS);
    expect(await send("sales", "First", "cht_1")).toEqual({
      ok: true,
      result: { id: "cht_1", status: "queued" },
    });
    await send("sales", "First", "cht_1");
    await send("sales", "Second", "cht_2");
    await send("stock", "Other", "cht_3");
    await post(host, "/pass", 0);
    const first = await tools();
    expect(first.map((p) => p.address).toSorted()).toEqual([TEAMS, SLACK].toSorted());
    expect(first.find((p) => p.address === SLACK)?.body.text).toBe("First");
    expect((await post<Chats>(host, "/chats")).alarm).not.toBeNull();
    await post(host, "/pass", 2000);
    expect((await tools()).map((p) => p.body.text)).toEqual(["Second"]);
    expect(await post(host, "/chats")).toMatchObject({
      log: [{ status: "sent" }, { status: "sent" }, { status: "sent" }],
      kept: 0,
      alarm: null,
    });
  });

  it("says so when no admin connected the channel", async () => {
    await send("nowhere", "Lost");
    await post(host, "/pass", 0);
    expect(await tools()).toEqual([]);
    expect(await states()).toEqual([["not_connected", null]]);
    expect(await post(host, "/try", "nowhere")).toEqual({
      tool: null,
      posted: false,
      reason: null,
    });
  });

  it("tries again what may pass later, and gives up on a refusal", async () => {
    await connect("sales", SLACK);
    await tools(refuses(true, "HTTP 503"), { posted: true });
    await send("sales", "Later");
    await post(host, "/pass", 0);
    expect(await states()).toEqual([["queued", "HTTP 503"]]);
    await post(host, "/pass", 61_000);
    expect(await states()).toEqual([["sent", null]]);

    await tools(refuses(false, "no_service"));
    await send("sales", "Never");
    await post(host, "/pass", 5000);
    expect((await states()).at(-1)).toEqual(["failed", "no_service"]);
    await tools(refuses(true, "HTTP 503"));
    await send("sales", "Down for days");
    for (let day = 0; day < 9; day += 1) await post(host, "/pass", DAY);
    expect((await states()).at(-1)).toEqual(["failed", "HTTP 503"]);
  });

  it("leaves a channel alone as long as the tool asks", async () => {
    await connect("sales", SLACK);
    await tools(refuses(true, "HTTP 429", 120), { posted: true });
    await send("sales", "One");
    await send("sales", "Two");
    await post(host, "/pass", 0);
    await post(host, "/pass", 60_000);
    expect(await tools()).toHaveLength(1);
    await post(host, "/pass", 61_000);
    await post(host, "/pass", 2000);
    expect((await tools()).map((p) => p.body.text)).toEqual(["One", "Two"]);
  });

  it("keeps the messages that wait out of a backup, and posts a try at once", async () => {
    await connect("sales", SLACK);
    await send("sales", "Waiting");
    expect(await post(host, "/backup")).toBe(false);
    expect(await post(host, "/try", "sales")).toEqual({
      tool: "slack",
      posted: true,
      reason: null,
    });
  });
});
