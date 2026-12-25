import { expect, test } from "vitest";

import { bob, withDeal } from "../../../test-app.ts";
import { trashRecords } from "../actions/trash-records.action.ts";
import { writeEntry } from "../actions/write-entry.action.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { getToday } from "../queries/get-today.query.ts";

/** Ada wrote to Nadia about the deal. */
async function written() {
  const mounted = await withDeal();
  const on = { kind: "deal" as const, id: mounted.deal.id };
  const text = "Does it suit you?";
  await mounted.app.run(writeEntry, { on, kind: "out", personIds: [mounted.person.id], text });
  return { ...mounted, on, sent: mounted.app.outbox.email[0]! };
}

test("an answer waits on the record, and its owner is told", async () => {
  const { app, deal, on, person, sent } = await written();
  await app.inbox.reply(sent, { from: "Nadia@transalp.example", text: "Yes, on Monday." });
  const [entry] = (await app.run(getRecord, { on }))!.entries;
  expect(entry).toMatchObject({
    kind: "in",
    from: "Nadia Roche",
    personIds: [person.id],
    authorId: null,
    title: "Re: Alps route",
    body: "Yes, on Monday.",
    waiting: true,
    unproven: false,
  });
  expect((await app.run(getToday, {})).waiting).toHaveLength(1);
  expect(app.outbox["in-app"]).toMatchObject([
    {
      to: "p_ada",
      content: { title: "Nadia Roche answered about Alps route", link: `/deals/${deal.id}` },
    },
  ]);
});

test("the last answer is the one that waits, and answering it ends the wait", async () => {
  const { app, on, person, sent } = await written();
  await app.inbox.reply(sent, { from: "nadia@transalp.example", text: "Yes." });
  await app.clock.advance("1m");
  await app.inbox.reply(sent, { from: "nadia@transalp.example", text: "No, Tuesday." });
  const { waiting } = await app.run(getToday, {});
  expect(waiting.map((entry) => entry.body)).toEqual(["No, Tuesday."]);
  await app.run(writeEntry, {
    on,
    kind: "out",
    personIds: [person.id],
    text: "Fine",
    answers: waiting[0]!.id,
  });
  expect((await app.run(getToday, {})).waiting).toEqual([]);
});

test("someone the CRM does not know shows with their address, and what is not proven says so", async () => {
  const { app, on, sent } = await written();
  await app.inbox.reply(sent, { from: "karim@transalp.example", text: "Hello", verified: false });
  expect((await app.run(getRecord, { on }))!.entries[0]).toMatchObject({
    from: expect.stringContaining("karim@transalp.example"),
    personIds: [],
    unproven: true,
  });
});

test("a colleague who answers in the conversation does not wait for an answer", async () => {
  const { app, on, sent } = await written();
  await app.inbox.reply(sent, { from: { person: "p_bob" }, text: "I take this one." });
  expect((await app.run(getRecord, { on }))!.entries[0]).toMatchObject({
    kind: "in",
    authorId: bob.id,
    waiting: false,
  });
  expect(app.outbox["in-app"]).toHaveLength(0);
});

test("the answer to a deal in the trash shows on its company", async () => {
  const { app, company, deal, sent } = await written();
  await app.run(trashRecords, { kind: "deals", ids: [deal.id] });
  await app.inbox.reply(sent, { from: "nadia@transalp.example", text: "Yes." });
  const record = await app.run(getRecord, { on: { kind: "company", id: company.id } });
  expect(record!.entries[0]).toMatchObject({ kind: "in", body: "Yes.", dealId: null });
});

test("a stranger cannot write first, a member is told how the address works", async () => {
  const { app } = await written();
  const mail = { to: "sales", text: "Buy this" };
  expect(await app.inbox.receive({ ...mail, from: "x@spam.example" })).toMatchObject({
    accepted: false,
  });
  await app.inbox.receive({ ...mail, from: { person: "p_bob" } });
  expect(app.outbox.email.at(-1)!.content).toMatchObject({ to: [{ email: "bob@moreau.example" }] });
});
