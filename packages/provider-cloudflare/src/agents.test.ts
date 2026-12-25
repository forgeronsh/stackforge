/**
 * The agents of an Organization (agents.ts), in workerd and through the front door: a program in
 * the Organization's network connects with its token, and answers the calls of an app's connector.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";

import { startWorkerd, type Workerd } from "./testing.ts";

const ORIGIN = "https://acme.forgeron.test";
let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: { APP: "{}", SF_BACKUP_KEY: btoa("k".repeat(32)), SF_DOMAIN: "forgeron.test" },
    loaders: ["LOADER"],
  });
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const call = async (method: string, ...args: unknown[]) =>
  (await (
    await worker.fetch("/__test/install?org=acme", {
      method: "POST",
      body: JSON.stringify({ call: { method, args } }),
    })
  ).json()) as any;

const knock = (token: string) =>
  worker.fetch("/_sf/agent", {
    headers: { "x-test-url": `${ORIGIN}/_sf/agent`, authorization: `Bearer ${token}` },
  });

/** An agent that answers each call with `answer`. */
async function agent(token: string, answer: (frame: any) => object | null) {
  // Node's WebSocket takes headers; the type of the browsers does not.
  const Socket = WebSocket as unknown as new (url: string, options: object) => WebSocket;
  const socket = new Socket(`${worker.url.replace("http", "ws")}/_sf/agent`, {
    headers: { "x-test-url": `${ORIGIN}/_sf/agent`, authorization: `Bearer ${token}` },
  });
  onTestFinished(() => socket.close());
  const heard: string[] = [];
  const closed = new Promise<number>((done) =>
    socket.addEventListener("close", ({ code }) => done(code)),
  );
  socket.addEventListener("message", ({ data }) => {
    heard.push(data);
    if (data === "pong") return;
    const { id, ...frame } = JSON.parse(data);
    const said = answer(frame);
    if (said === null) socket.close();
    else socket.send(JSON.stringify({ id, ...said }));
  });
  await new Promise((done, fail) => {
    socket.addEventListener("open", done);
    socket.addEventListener("error", fail);
  });
  return { socket, heard, closed };
}

it("opens the network of an Organization to a connector, until an admin ends it", async () => {
  await call("configureOrganization", { handle: "acme" });
  const eve = await call("addPerson", { name: "Eve", email: "eve@acme.test" });
  await call("addToTeam", eve, "admin");
  const ana = await call("addPerson", { name: "Ana", email: "ana@acme.test" });
  await call("installApp", "local.crm", {
    profiles: { member: { grants: ["read"], default: true } },
  });
  await call("declareForTest", "local.crm", [
    { name: "sales", type: "postgres", mode: "application", why: "Reads the orders." },
  ]);
  const admin = (op: string, args: unknown, by: string = eve) =>
    call("admin", op, args, by, "local.admin");
  const connect = (url: string, auth: object = { kind: "none" }) =>
    admin("admin.connectors.set", { app: "crm", name: "sales", url, auth });

  // The connector waits for an agent that exists, and takes no password: the agent has it.
  expect(await connect("agent://paris/sales")).toMatchObject({ ok: false });
  expect(await admin("admin.agents.create", { name: "paris" }, ana)).toMatchObject({
    ok: false,
    kind: "permission_denied",
  });
  const made = await admin("admin.agents.create", { name: "paris" });
  expect(made).toMatchObject({ ok: true, value: { url: `${ORIGIN}/_sf/agent` } });
  const { token } = made.value;
  expect(await connect("agent://paris/sales")).toMatchObject({ ok: true });
  expect(
    await connect("agent://paris/sales", { kind: "basic", username: "a", password: "b" }),
  ).toMatchObject({ ok: false });

  // Only its token opens the address, and only for a WebSocket.
  expect((await knock("sfa.paris.guess")).status).toBe(401);
  expect((await knock(token)).status).toBe(426);

  const query = {
    op: "connector.query",
    target: "sales",
    write: false,
    sql: "select 1",
    params: [],
  };
  expect(await call("callAgent", "paris", query)).toMatchObject({
    ok: false,
    error: { kind: "unavailable", message: "The agent `paris` is not connected." },
  });

  // More than a megabyte goes both ways.
  const result = { columns: ["t"], rows: [["x".repeat(3 << 20)]], affected: 0, inserted: null };
  const first = await agent(token, () => ({ ok: true, result }));
  first.socket.send("ping");
  const long = { ...query, sql: `select '${"y".repeat(3 << 20)}'` };
  expect(await call("callAgent", "paris", long)).toEqual({ ok: true, result });
  expect(JSON.parse(first.heard.at(-1) ?? "")).toMatchObject(long);
  expect(first.heard).toContain("pong");
  const listed = await admin("admin.agents.list", {});
  expect(listed.value.agents).toMatchObject([{ name: "paris", connected: 1, created_by: eve }]);
  expect(JSON.stringify(listed)).not.toContain(token);

  // A new token ends the one before, and who holds it.
  const again = await admin("admin.agents.create", { name: "paris" });
  expect(await first.closed).toBe(1008);
  expect((await knock(token)).status).toBe(401);

  // An agent that leaves in the middle of a call does not make the app wait.
  await agent(again.value.token, () => null);
  expect(await call("callAgent", "paris", query)).toMatchObject({
    ok: false,
    error: { kind: "unavailable", message: "The agent left before it answered." },
  });

  const last = await agent(again.value.token, () => ({ ok: true, result }));
  await call("callAgent", "paris", query);
  expect(await admin("admin.agents.delete", { name: "paris" })).toMatchObject({
    value: { deleted: true },
  });
  expect(await last.closed).toBe(1008);
  expect((await knock(again.value.token)).status).toBe(401);
}, 30_000);
