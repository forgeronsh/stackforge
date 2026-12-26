/**
 * The notifications an app shows on the browsers people added, in workerd: from the page of the
 * Organization's address to what the push service is handed, which the test reads as a browser
 * would (RFC 8291).
 */
import { createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { bundle, entryOf, root } from "../test/bundle.ts";
import { trustRoot } from "../test/sealed.ts";
import type { Device } from "./push-queue.ts";
import { startWorkerd, type Workerd } from "./testing.ts";

const APP = `
import { action, app, z } from ${JSON.stringify(join(root, "packages/sdk/src/index.ts"))};
export const crm = app({ id: "local.crm", name: "CRM", modules: ["crm"], permissions: {} });
export const none = action(
  { name: "crm.none", description: "Nothing.", access: "read", input: z.object({}) }, () => null);
`;
const ORG = "https://acme.forgeron.test";
const CRM = "https://crm-acme.forgeron.test";
const CHROME =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
const MINUTE = 60_000;

let worker: Workerd;

beforeAll(async () => {
  worker = await startWorkerd({
    entry: fileURLToPath(new URL("../test/app-worker.ts", import.meta.url).href),
    durableObjects: {
      SF_APP_HOST: "AppHostObject",
      SF_DATABASE: "DatabaseObject",
      SF_ORG_HOST: "OrgHostObject",
      SF_BACKUP_BUCKET: "BackupBucket",
    },
    text: {
      SF_DOMAIN: "forgeron.test",
      SF_BACKUP_KEY: btoa("k".repeat(32)),
      APP: await bundle({ "sf-entry": entryOf(["sf-app"]), "sf-app": APP }),
    },
    loaders: ["LOADER"],
  });
  await worker.fetch("/__test/open?host=acme/local.crm", {
    method: "POST",
    body: JSON.stringify({
      recording: "host-api/1",
      name: "crm",
      description: "an app that tells people",
      app: { id: "local.crm", version: "0.1.0" },
      resources: [],
      grants: ["notifications.in-app", "notifications.push"],
    }),
  });
  await org("configureOrganization", { handle: "acme", root: trustRoot("acme") });
  await org("installApp", "local.crm", {});
  await org("openAtForTest", "local.crm", []);
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const org = async <T>(method: string, ...args: unknown[]): Promise<T> => {
  const reply = await worker.fetch("/__test/org?org=acme", {
    method: "POST",
    body: JSON.stringify({ method, args }),
  });
  if (!reply.ok) throw new Error(`${method}: ${await reply.text()}`);
  return ((await reply.json()) as { result: T }).result;
};
const at = (url: string, cookie = "", body?: unknown) =>
  worker.fetch("/", {
    redirect: "manual",
    headers: {
      "x-test-url": url,
      cookie,
      origin: new URL(url).origin,
      "user-agent": CHROME,
      "x-stackforge-request": "1",
    },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
const cookieOf = (reply: Response, name: string) =>
  reply.headers
    .getSetCookie()
    .find((c) => c.startsWith(name))
    ?.split(";")[0] ?? "";

interface Member {
  id: string;
  cookie: string;
  app: string;
}
let people = 0;
async function member(): Promise<Member> {
  people += 1;
  const id = await org<string>("addPerson", { name: "Lea", email: `p${people}@acme.test` });
  await org("addToTeam", id, "admin");
  return { id, ...(await session(id)) };
}
async function session(person: string) {
  const { token } = await org<{ token: string }>("startSession", person, "passkey");
  const cookie = `__Host-sf_org=${token}`;
  const handed = await at(`${ORG}/?app=crm&return=/`, cookie);
  const opened = await at(handed.headers.get("location") ?? "");
  return {
    cookie,
    app: opened.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  };
}

/** A browser that subscribed, and reads what its service hands it. */
class Browser {
  readonly #keys: ECDH = createECDH("prime256v1");
  readonly #auth = randomBytes(16);
  readonly endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString("hex")}`;

  constructor() {
    this.#keys.generateKeys();
  }

  get target() {
    return {
      endpoint: this.endpoint,
      p256dh: this.#keys.getPublicKey("base64url"),
      auth: this.#auth.toString("base64url"),
    };
  }

  read(body: string): unknown {
    const bytes = Buffer.from(body, "base64");
    const [salt, theirs] = [bytes.subarray(0, 16), bytes.subarray(21, 86)];
    const derive = (key: Buffer, with_: Buffer, info: (string | Buffer)[], size: number) =>
      Buffer.from(
        hkdfSync(
          "sha256",
          key,
          with_,
          Buffer.concat(info.map((i) => Buffer.from(i as string))),
          size,
        ),
      );
    const shared = this.#keys.computeSecret(theirs);
    const info = ["WebPush: info\0", this.#keys.getPublicKey(), theirs];
    const secret = derive(shared, this.#auth, info, 32);
    const key = derive(secret, salt, ["Content-Encoding: aes128gcm\0"], 16);
    const iv = derive(secret, salt, ["Content-Encoding: nonce\0"], 12);
    const open = createDecipheriv("aes-128-gcm", key, iv);
    open.setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([open.update(bytes.subarray(86, -16)), open.final()]);
    return (JSON.parse(text.subarray(0, -1).toString()) as { notification: unknown }).notification;
  }
}
async function added(who: Member, browser = new Browser()) {
  const reply = await at(`${ORG}/_sf/push/devices`, who.cookie, browser.target);
  expect(reply.status).toBe(200);
  const { id } = (await reply.json()) as { id: string };
  return { id, browser, cookie: cookieOf(reply, "__Host-sf_device") };
}

interface Pushed {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const pushed = (answer?: unknown) =>
  org<Pushed[]>("pushed", ...(answer === undefined ? [] : [answer]));
const tell = async (who: Member, push: object = {}, more: object = {}) => {
  const reply = await worker.fetch("/__test/app-host?host=acme/local.crm", {
    method: "POST",
    body: JSON.stringify({
      method: "call",
      args: [
        {
          op: "notification.send",
          resource: null,
          args: {
            person: who.id,
            title: "Deal to follow up",
            link: "/deals/1",
            tag: "deal.stale",
            push: { title: "Follow up", body: "Roof", ...push },
            ...more,
          },
          ctx: { request_id: "r1" },
        },
      ],
    }),
  });
  const { result } = (await reply.json()) as { result: { result?: { id: string } } };
  expect(result.result).toBeDefined();
  return result.result!.id;
};
const devices = async (who: Member) =>
  ((await (await at(`${CRM}/_sf/notifications/devices`, who.app)).json()) as { devices: Device[] })
    .devices;
const pass = (minutes: number) => org("passPushes", minutes * MINUTE);

beforeEach(async () => {
  await pushed({ sent: true });
});

describe("a push", () => {
  it("is asked for on a page of the Organization, once signed in, for the app one came from", async () => {
    const lea = await member();
    const away = await at(`${CRM}/_sf/notifications/add-device?return=/deals`, lea.app);
    const asked = away.headers.get("location") ?? "";
    expect(asked).toBe(`${ORG}/_sf/push?app=crm&return=%2Fdeals`);
    const signedOut = await (await at(asked)).text();
    expect(signedOut).toContain("Sign in to acme");
    // The way back to the page, whichever way they sign in.
    expect(signedOut).toContain("%2F_sf%2Fpush%3Fapp%3Dcrm");
    const page = await at(asked, lea.cookie);
    const html = await page.text();
    expect(html).toContain("Turn on notifications");
    expect(html).toContain(`${CRM}/deals`);
    expect(page.headers.get("content-security-policy")).toContain("worker-src 'self'");
    // The same key each time: the browsers are bound to it.
    const key = /"key":"([\w-]{87})"/.exec(html)?.[1];
    expect(key).toBeDefined();
    expect(await (await at(`${ORG}/_sf/push`, lea.cookie)).text()).toContain(key);
    const script = await at(`${ORG}/_sf/push/sw.js`);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    const manifest = (await (await at(`${ORG}/_sf/push/app.webmanifest`)).json()) as object;
    expect(manifest).toMatchObject({ display: "standalone", start_url: "/_sf/push" });
  });

  it("waits a minute, then shows what the app wrote and leads to its page", async () => {
    const lea = await member();
    const { browser } = await added(lea);
    const before = await org<number>("alarmAt");
    const id = await tell(lea, { tag: "deal-1" });
    await pass(0);
    expect(await pushed()).toEqual([]);
    await pass(1);
    const [sent, ...more] = await pushed();
    expect(more).toEqual([]);
    expect(sent!.url).toBe(browser.endpoint);
    expect(sent!.headers).toMatchObject({ ttl: "86400", urgency: "normal" });
    expect(sent!.headers["topic"]).toHaveLength(32);
    expect(browser.read(sent!.body)).toEqual({
      title: "Follow up",
      body: "Roof",
      navigate: `${ORG}/_sf/push/open/${id}`,
      tag: "local.crm/deal-1",
    });
    // The nightly backup keeps its time.
    expect(await org("alarmAt")).toBe(before);

    const open = `${ORG}/_sf/push/open/${id}`;
    expect(await (await at(open)).text()).toContain("Sign in to acme");
    expect((await at(open, (await member()).cookie)).status).toBe(404);
    expect((await at(open, lea.cookie)).headers.get("location")).toBe(`${CRM}/deals/1`);
    const inbox = (await (await at(`${CRM}/_sf/notifications`, lea.app)).json()) as object;
    expect(inbox).toMatchObject({ unread: 0 });
  });

  it("does not leave when it was seen in the app; an urgent one leaves at once", async () => {
    const lea = await member();
    await added(lea);
    const id = await tell(lea);
    await at(`${CRM}/_sf/notifications/${id}/read`, lea.app, {});
    await pass(1);
    expect(await pushed()).toEqual([]);
    await tell(lea, { urgent: true });
    // Nobody rings: its own alarm does.
    await expect
      .poll(async () => (await pushed()).map((p) => p.headers["urgency"]))
      .toEqual(["high"]);
  });

  it("goes to each of their browsers, which they hide, remove and turn off", async () => {
    const lea = await member();
    const [phone, desk] = [await added(lea), await added(lea)];
    expect((await devices(lea)).map(({ label, hidden }) => [label, hidden])).toEqual([
      ["Chrome on Android", false],
      ["Chrome on Android", false],
    ]);
    const change = (path: string, who = lea) =>
      at(`${CRM}/_sf/notifications/${path}`, who.app, {}).then((r) => r.status);
    // Nobody else's.
    expect(await change(`devices/${phone.id}/delete`, await member())).toBe(404);
    expect(await change(`devices/${phone.id}/hide`)).toBe(200);
    await tell(lea, { urgent: true });
    await pass(1);
    const shown = (await pushed()).map((p) =>
      [phone, desk].find((d) => d.browser.endpoint === p.url)!.browser.read(p.body),
    );
    expect(shown).toContainEqual(expect.objectContaining({ title: "Follow up", body: "Roof" }));
    expect(shown.filter((s) => JSON.stringify(s).includes("Roof"))).toHaveLength(1);
    expect(await change(`devices/${phone.id}/delete`)).toBe(200);
    expect(await devices(lea)).toHaveLength(1);

    expect(await change("push/off?app=crm&message=deal.stale")).toBe(200);
    await tell(lea);
    await pass(1);
    expect(await pushed()).toEqual([]);
    const choices = await (await at(`${CRM}/_sf/notifications/push`, lea.app)).json();
    expect(choices).toEqual({
      choices: [{ app: "crm", message: "deal.stale", push: "off", imposed: false }],
      messages: [{ app: "crm", message: "deal.stale" }],
    });
    expect(await change("push/default?app=crm&message=deal.stale")).toBe(200);
    expect(await change("push/never")).toBe(404);
    await tell(lea);
    await pass(1);
    expect(await pushed()).toHaveLength(1);
  });

  it("is tried again when its service is down, and a browser that left is forgotten", async () => {
    const lea = await member();
    await added(lea);
    await tell(lea);
    await pushed(null);
    await pass(1);
    expect(
      await pushed({ sent: false, gone: false, retry: true, after: 600, reason: "HTTP 429" }),
    ).toHaveLength(1);
    await pass(1);
    expect(await pushed()).toHaveLength(1);
    // The service asked for ten minutes.
    await pass(5);
    expect(await pushed({ sent: true })).toEqual([]);
    await pass(5);
    const [last] = await pushed({
      sent: false,
      gone: true,
      retry: false,
      after: null,
      reason: "HTTP 410",
    });
    expect(last).toBeDefined();
    await tell(lea);
    await pass(1);
    expect(await pushed()).toHaveLength(1);
    expect(await devices(lea)).toEqual([]);
  });

  it("stops on a browser whose person signs out, and changes hands with it", async () => {
    const lea = await member();
    const shared = await added(lea);
    // Signed in again, a month later: the browser follows the new session.
    const again = await session(lea.id);
    await org("deviceSignedIn", shared.id, again.cookie.split("=")[1]);
    await at(`${ORG}/sign-out`, lea.cookie, {});
    expect(await org("devicesOf", lea.id)).toHaveLength(1);
    await at(`${ORG}/sign-out`, again.cookie, {});
    expect(await org("devicesOf", lea.id)).toEqual([]);

    const [ada, sam] = [await member(), await member()];
    const { browser, cookie } = await added(ada);
    expect(cookie).toMatch(/^__Host-sf_device=dev_/);
    await tell(ada);
    await added(sam, browser);
    await pass(1);
    expect(await pushed()).toEqual([]);
    expect(await devices(ada)).toEqual([]);
    expect(await devices(sam)).toHaveLength(1);
  });

  it("refuses a browser nobody is signed in on, and an address that is no push service", async () => {
    const { target } = new Browser();
    expect((await at(`${ORG}/_sf/push/devices`, "", target)).status).toBe(401);
    const lea = await member();
    const inside = { ...target, endpoint: "https://10.0.0.1/" };
    expect((await at(`${ORG}/_sf/push/devices`, lea.cookie, inside)).status).toBe(400);
  });

  it("ends with a restore, as the sessions do, and keeps what people chose", async () => {
    const lea = await member();
    await added(lea);
    await at(`${CRM}/_sf/notifications/push/off`, lea.app, {});
    const { key } = await org<{ key: string }>("backup");
    await tell(lea);
    expect(await org("restoreBackup", key)).toMatchObject({ ok: true });
    expect(await org("devicesOf", lea.id)).toEqual([]);
    expect(await org("pushChoices", lea.id)).toMatchObject({
      choices: [{ app: null, push: "off" }],
    });
  });
});
