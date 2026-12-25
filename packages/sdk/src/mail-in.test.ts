import { expect, it } from "vitest";

import { app, on, trigger, type MailSource, type ReceivedMail } from "./index.ts";
import { testApp, type TestAppOptions } from "./testing.ts";

const helpdesk = app({
  id: "moreau.helpdesk",
  name: "Helpdesk",
  modules: ["tickets"],
  permissions: {
    "email.send": { level: "sensitive", why: "Answer the people who write." },
    "email.receive": { level: "sensitive", why: "Open a ticket for each mail." },
    "jobs.background": { level: "sensitive", why: "Give each project its address." },
  },
  resources: { blob: { maxSize: "1MB", types: ["text/*", "image/*"], why: "Keep their files." } },
});

/** The app with one address, and the mails its trigger was given. */
function start(source: Partial<MailSource> = {}, options: Partial<TestAppOptions> = {}) {
  const seen: ReceivedMail[] = [];
  const read: string[] = [];
  const support = trigger(
    { name: "support-mail", on: on.mail({ address: "support", ...source }) },
    async ({ data: mail }, { email, files }) => {
      seen.push(mail);
      for (const { key } of mail.attachments)
        if (key !== null) read.push(new TextDecoder().decode((await files.get(key))!));
      if (mail.thread === undefined)
        await email.reply(mail, { text: "We have it.", thread: `ticket-${seen.length}` });
    },
  );
  return { seen, read, ...testApp({ app: helpdesk, definitions: [support], ...options }) };
}

const refused = { accepted: false, later: false };

it("hands a mail to its trigger, answers it, and finds the conversation again", async () => {
  const t = start();
  const mail = { from: "lea@client.fr", subject: "Down", text: "Nothing works" };
  expect(await t.inbox.receive({ to: "support+paris", ...mail })).toEqual({ accepted: true });
  expect(t.seen).toMatchObject([
    {
      address: "support",
      tag: "paris",
      from: { email: "lea@client.fr" },
      verified: true,
      subject: "Down",
      text: "Nothing works",
      reply: "Nothing works",
    },
  ]);
  const sent = t.outbox.email[0]!;
  expect(sent.content).toMatchObject({
    from: { email: "support.moreau.helpdesk@apps.localhost" },
    to: [{ email: "lea@client.fr" }],
    reply_to: { email: expect.stringMatching(/^r-[0-9a-z]{20}\.moreau\.helpdesk@/) },
    subject: "Re: Down",
    headers: {
      "In-Reply-To": "<1@mail.test>",
      References: "<1@mail.test>",
      "Auto-Submitted": "auto-replied",
    },
  });

  await t.inbox.reply(sent, { text: "Still down" });
  expect(t.seen[1]).toMatchObject({ address: "support", thread: "ticket-1", reply: "Still down" });
  expect(t.seen[1]!.text).toContain("> We have it.");
  expect(t.outbox.email).toHaveLength(1);
});

it("refuses who may not write, and says it to their server", async () => {
  const t = start({ from: "members" }, { people: {} });
  expect(await t.inbox.receive({ to: "support" })).toMatchObject(refused);
  expect(await t.inbox.receive({ to: "sales" })).toMatchObject(refused);
  expect(
    await t.inbox.receive({ to: "support", from: { person: "lea" }, verified: false }),
  ).toMatchObject(refused);
  expect(await t.inbox.receive({ to: "support", from: { person: "lea" } })).toEqual({
    accepted: true,
  });
  expect(t.seen).toMatchObject([{ person: "lea" }]);

  const domains = start({ from: ["client.fr"], unverified: "reject", maxBytes: 2000 });
  const from = "lea@paris.client.fr";
  expect(await domains.inbox.receive({ to: "support", from: "a@notclient.fr" })).toMatchObject(
    refused,
  );
  expect(await domains.inbox.receive({ to: "support", from, verified: false })).toMatchObject(
    refused,
  );
  expect(
    await domains.inbox.receive({ to: "support", from, text: "x".repeat(3000) }),
  ).toMatchObject(refused);
  expect(await domains.inbox.receive({ to: "support", from })).toEqual({ accepted: true });
});

it("lets in whoever answers a mail of the app, and nobody who guesses an address", async () => {
  const t = start({ from: "members" });
  await t.inbox.receive({ to: "support", from: { person: "lea" } });
  const sent = t.outbox.email[0]!;
  expect(await t.inbox.reply(sent, { from: "accountant@client.fr", text: "Hello" })).toEqual({
    accepted: true,
  });
  expect(t.seen[1]).toMatchObject({ thread: "ticket-1" });
  expect(await t.inbox.receive({ to: `r-${"0".repeat(20)}` })).toMatchObject(refused);
});

it("keeps quiet for robots, unless the app wants them", async () => {
  const headers = { "Auto-Submitted": "auto-replied" };
  const t = start();
  expect(await t.inbox.receive({ to: "support", headers })).toEqual({ accepted: true });
  expect(t.seen).toEqual([]);
  const all = start({ autoReplies: "deliver" });
  await all.inbox.receive({ to: "support", headers });
  expect(all.seen).toHaveLength(1);
});

it("runs once for a mail that comes twice", async () => {
  const t = start();
  const mail = { to: "support", text: "Hello", headers: { "Message-ID": "<a@client.fr>" } };
  await t.inbox.receive(mail);
  expect(await t.inbox.receive(mail)).toEqual({ accepted: true });
  expect(t.seen).toHaveLength(1);
});

it("keeps the files the app takes, and names the others", async () => {
  const t = start();
  await t.inbox.receive({
    to: "support",
    text: "See",
    attachments: [
      { filename: "../log.txt", contentType: "text/plain", content: "boom" },
      { filename: "run.exe", contentType: "application/x-msdownload", content: "MZ" },
    ],
  });
  const { id, attachments } = t.seen[0]!;
  expect(attachments).toEqual([
    { filename: "-log.txt", contentType: "text/plain", size: 4, key: `mail/${id}/1/-log.txt` },
    { filename: "run.exe", contentType: "application/x-msdownload", size: 2, key: null },
  ]);
  expect(t.read).toEqual(["boom"]);
});

it("stops answering one address by itself after 20 mails in a day", async () => {
  const t = start();
  for (let n = 0; n < 21; n += 1) await t.inbox.receive({ to: "support", from: "robot@client.fr" });
  expect(t.outbox.email).toHaveLength(20);
  expect(t.logs.at(-1)).toMatchObject({ level: "error" });
});

it("gives a subject an address of its own, the same each time", async () => {
  const addresses: string[] = [];
  const give = trigger({ name: "give", on: on.cron("0 9 * * *") }, async (_, { email }) => {
    addresses.push(await email.address({ to: "support", thread: "project-7" }));
  });
  const seen: ReceivedMail[] = [];
  const support = trigger({ name: "support", on: on.mail({ address: "support" }) }, ({ data }) => {
    seen.push(data);
  });
  const t = testApp({ app: helpdesk, definitions: [give, support] });
  await t.runJob(give);
  await t.runJob(give);
  expect(new Set(addresses).size).toBe(1);
  await t.inbox.receive({ to: addresses[0]!, text: "Hi" });
  expect(seen).toMatchObject([{ address: "support", thread: "project-7" }]);
});

it("needs the permission to receive", async () => {
  const t = start({}, { grants: { except: ["email.receive"] } });
  await t.inbox.receive({ to: "support" });
  expect(t.seen).toEqual([]);
});
