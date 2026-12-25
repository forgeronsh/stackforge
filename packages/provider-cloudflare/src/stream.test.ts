/**
 * A route that streams for longer than a ticket lives, on the cloud's hosts in workerd: it goes on
 * reading while the person is signed in, and stops when they sign out.
 */
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { bundle, root } from "../test/bundle.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { app, route, sse } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
import { createWorker } from ${JSON.stringify(join(root, "packages/sdk/src/worker.ts"))};

const clock = app({ id: "local.clock", name: "Clock", modules: ["clock"] });
const ticks = route(
  { name: "clock.ticks", description: "Ticks.", method: "GET", path: "/ticks", access: "read" },
  (_, { db }) =>
    sse(async (send) => {
      for (let n = 0; n < 40; n++) {
        await db.selectFrom("tick").selectAll().execute();
        await send(n);
        await new Promise((done) => setTimeout(done, 200));
      }
    }),
);
export default createWorker({ definitions: [clock, ticks] });
`;

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: await bundle({ "sf-entry": APP }), SF_TICKET_SECONDS: "2" },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.clock", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "clock",
      description: "a stream behind the front door",
      app: { id: "local.clock", version: "0.1.0" },
      resources: [
        {
          kind: "database",
          name: "main",
          migrations: ["CREATE TABLE tick (id TEXT PRIMARY KEY);"],
        },
      ],
    }),
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const org = async (method: string, ...args: unknown[]) => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  return ((await reply.json()) as { result: unknown }).result;
};

const at = (url: string, cookie?: string) =>
  worker.fetch("/", {
    redirect: "manual",
    headers: { "x-test-url": url, ...(cookie === undefined ? {} : { cookie }) },
  });

it("goes on past its ticket while the person is signed in, and stops when they are not", async () => {
  await org("installApp", "local.clock", {});
  const eve = (await org("addPerson", { name: "Eve", email: "eve@acme.test" })) as string;
  await org("addToTeam", eve, "admin");
  const { token } = (await org("startSession", eve, "passkey")) as { token: string };
  const handed = await at("https://acme.forgeron.test/?app=clock", `__Host-sf_org=${token}`);
  const traded = await at(handed.headers.get("location") ?? "");
  const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

  const stream = await at("https://clock-acme.forgeron.test/ticks", cookie);
  expect(stream.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  const started = Date.now();
  let text = (await reader.read()).value ?? "";
  // Sent as it comes, not kept until the end.
  expect(Date.now() - started).toBeLessThan(2000);
  // Tick 25 is read 5 seconds in: the ticket lived 2.
  while (!text.includes("data: 25\n")) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
  }
  expect(text).toContain("data: 25\n");
  expect(text).not.toContain("event: error");

  await org("endSession", { token });
  const rest = async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      text += value;
    }
  };
  await rest().catch(() => undefined);
  expect(text).not.toContain("data: 38\n");
}, 30_000);
