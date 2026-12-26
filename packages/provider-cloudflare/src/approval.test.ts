import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { create, get, type SoftPasskey } from "../test/authenticator.ts";
import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

/** An app that asks whoever starts it for a signed yes. */
const APP = `
import { action, app, workflow, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};

export const pay = app({
  id: "local.pay",
  name: "Pay",
  modules: ["pay"],
  permissions: { "jobs.background": { level: "sensitive", why: "Wait for a yes." } },
});
export const spend = workflow(
  { name: "spend", input: z.object({ who: z.string() }) },
  async ({ who }, { step }) => {
    const said = await step.approval("chief", {
      to: { person: who }, title: "Buy a press", show: { amount: 5000, "<b>": "x" }, self: true, sign: true,
    });
    return said.status + " " + said.answers.map((a) => a.signed).join();
  },
);
export const ask = action(
  { name: "pay.ask", description: "Asks.", access: "write", input: z.object({ key: z.string() }) },
  ({ key }, { workflows, person }) => workflows.start(spend, { who: person.id }, { key }),
);
export const mine = action(
  { name: "pay.mine", description: "Lists.", access: "read", input: z.object({}) },
  (_, { approvals }) => approvals.list(),
);
export const say = action(
  { name: "pay.say", description: "Answers.", access: "write",
    input: z.object({ run: z.string(), step: z.string(), approved: z.boolean() }) },
  ({ approved, ...asked }, { approvals }) => approvals.answer(asked, { approved }),
);
export const end = action(
  { name: "pay.end", description: "How it ended.", access: "read", input: z.object({ key: z.string() }) },
  async ({ key }, { workflows }) => (await workflows.get(spend, { key }))?.output ?? null,
);
`;

let worker: Workerd;
const ORG = "https://acme.forgeron.test";
const PAY = "https://pay-acme.forgeron.test";
const party = { origin: ORG, rpId: "acme.forgeron.test" };

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
    },
    text: {
      SF_DOMAIN: "forgeron.test",
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
    },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.pay", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "pay",
      description: "an app that asks for a signed yes",
      app: { id: "local.pay", version: "0.1.0" },
      resources: [
        { kind: "database", name: "main" },
        { kind: "job", name: "spend" },
      ],
      grants: ["jobs.background"],
    }),
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  await org("installApp", "local.pay", {});
  await org("openAtForTest", "local.pay", []);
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
const at = (url: string, cookie = "", body?: unknown) =>
  worker.fetch("/", {
    redirect: "manual",
    headers: { "x-test-url": url, cookie, origin: new URL(url).origin },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });

/** A member with a passkey, signed in to the Organization and to the app. */
async function member(name: string) {
  const person = (await org("addPerson", { name, email: `${name}@acme.test` })) as string;
  await org("addToTeam", person, "admin");
  const { token } = (await org("startSession", person, "passkey")) as { token: string };
  const cookie = `__Host-sf_org=${token}`;
  const handed = await at(`${ORG}/?app=pay`, cookie);
  const traded = await at(handed.headers.get("location") ?? "");
  const own = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return {
    /** What the shared bar and the hub read. */
    bar: async (path: string) => (await at(`${PAY}/_sf/${path}`, own)).json() as Promise<unknown>,
    page: async (url: string) => {
      const reply = await at(url, cookie);
      return { status: reply.status, text: await reply.text() };
    },
    call: async (path: string, body: unknown) =>
      (await at(`${ORG}${path}`, cookie, body)).json() as Promise<Record<string, unknown>>,
    app: async (action: string, input: unknown = {}) =>
      (await at(`${PAY}/api/${action}`, own, input)).json() as Promise<{
        ok: boolean;
        result?: unknown;
        error?: { code: string };
      }>,
    async passkey(): Promise<SoftPasskey> {
      const { challenge } = (await this.call("/passkey/register/options", {})) as {
        challenge: string;
      };
      const made = await create("ES256", { ...party, challenge });
      expect(await this.call("/passkey/register", { credential: made.response })).toEqual({
        ok: true,
      });
      return made.passkey;
    },
    async asked(key: string) {
      expect(await this.app("pay.ask", { key })).toMatchObject({ ok: true });
      type Asked = { run: string; step: string; signAt: string };
      let found: Asked | undefined;
      await expect
        .poll(
          async () => {
            const { result } = await this.app("pay.mine");
            return (found = (result as Asked[] | undefined)?.find((a) => a.run.endsWith(key)));
          },
          { timeout: 5000 },
        )
        .toBeDefined();
      return found!;
    },
  };
}

describe("an approval signed with a passkey", () => {
  it("is read and signed on the sign-in address, never through the app", async () => {
    const ada = await member("ada");
    const { run, step, signAt } = await ada.asked("one");
    expect(new URL(signAt).origin).toBe(ORG);
    // It is in their inbox, which leads to the page.
    const told = { title: "Buy a press", app: "pay", url: signAt };
    expect(await ada.bar("notifications")).toMatchObject({ unread: 1, notifications: [told] });
    // The list of what waits for them says where to sign.
    expect(await ada.bar("waiting")).toMatchObject({
      waiting: [{ app: "pay", run, step, title: "Buy a press", signAt }],
    });
    // The app cannot say yes for them.
    expect(await ada.app("pay.say", { run, step, approved: true })).toMatchObject({
      ok: false,
      error: { code: "PRECONDITION_FAILED" },
    });
    // Signed out, the page asks who they are, and comes back after.
    expect(await (await at(signAt)).text()).toContain("/approve?app=pay");
    // Without a passkey, one is asked for first.
    expect((await ada.page(signAt)).text).toContain("Add a passkey");
    const passkey = await ada.passkey();
    const { text } = await ada.page(signAt);
    expect(text).toContain("Buy a press");
    expect(text).toContain("5000");
    expect(text).toContain("&lt;b&gt;");

    const answer = { app: "pay", run, step, approved: true };
    const options = (await ada.call("/approve/options", answer)) as {
      challenge: string;
      allow: string[];
    };
    expect(options.allow).toEqual([Buffer.from(passkey.id).toString("base64url")]);
    const signed = await get(passkey, { ...party, challenge: options.challenge });
    expect(await ada.call("/approve/sign", { credential: signed })).toEqual({ ok: true });
    // Once: neither the signature nor the approval serves again.
    expect(await ada.call("/approve/sign", { credential: signed })).toMatchObject({ ok: false });
    expect((await ada.page(signAt)).status).toBe(404);
    await expect
      .poll(async () => (await ada.app("pay.end", { key: "one" })).result, { timeout: 5000 })
      .toBe("approved true");
  }, 30_000);

  it("takes neither another's passkey, nor a challenge given for something else", async () => {
    const bob = await member("bob");
    const eve = await member("eve");
    const [his, hers] = [await bob.passkey(), await eve.passkey()];
    const { run, step, signAt } = await bob.asked("two");
    const answer = { app: "pay", run, step, approved: true };
    // It does not wait for her: she learns nothing of it.
    expect((await eve.page(signAt)).status).toBe(404);
    expect(await eve.call("/approve/options", answer)).toMatchObject({
      error: { code: "FORBIDDEN" },
    });
    const challenge = async (path: string) =>
      ((await bob.call(path, answer)) as { challenge: string }).challenge;
    const sign = async (who: SoftPasskey, path: string) =>
      bob.call("/approve/sign", {
        credential: await get(who, { ...party, challenge: await challenge(path) }),
      });
    expect(await sign(hers, "/approve/options")).toEqual({ ok: false, reason: "unknown_passkey" });
    expect(await sign(his, "/passkey/sign-in/options")).toEqual({
      ok: false,
      reason: "wrong_challenge",
    });
    // Nor does the challenge of his answer sign him in.
    const mixed = await get(his, { ...party, challenge: await challenge("/approve/options") });
    expect(await bob.call("/passkey/sign-in", { credential: mixed })).toMatchObject({ ok: false });
    expect(await bob.app("pay.end", { key: "two" })).toMatchObject({ ok: true, result: null });
    // A no needs no signature.
    expect(await bob.app("pay.say", { run, step, approved: false })).toMatchObject({ ok: true });
    await expect
      .poll(async () => (await bob.app("pay.end", { key: "two" })).result, { timeout: 5000 })
      .toBe("declined false");
  }, 30_000);
});
