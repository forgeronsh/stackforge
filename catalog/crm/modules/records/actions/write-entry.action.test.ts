import { expect, test } from "vitest";

import { mount, withDeal } from "../../../test-app.ts";
import { saveSettings } from "../../pipeline/actions/save-settings.action.ts";
import { activity } from "../data/tables/activity.table.ts";
import { getRecord } from "../queries/get-record.query.ts";
import { getToday } from "../queries/get-today.query.ts";
import { createCompany } from "./create-company.action.ts";
import { createPerson } from "./create-person.action.ts";
import { writeEntry } from "./write-entry.action.ts";

test("an email leaves in the name of who writes, answers go where the settings say", async () => {
  const { app, deal, person } = await withDeal();
  await app.run(saveSettings, { replyTo: "sales@moreau.example" });
  const on = { kind: "deal" as const, id: deal.id };
  await app.run(writeEntry, { on, kind: "out", personIds: [person.id], text: "Hello" });
  expect(app.outbox.email).toHaveLength(1);
  expect(app.outbox.email[0]!.content).toMatchObject({
    subject: "Alps route",
    reply_to: { email: "sales@moreau.example" },
    to: [{ email: "nadia@transalp.example" }],
  });
  const record = (await app.run(getRecord, { on }))!;
  expect(record.entries[0]).toMatchObject({ kind: "out", body: "Hello", mailIssue: null });
  expect(record.company.lastAt).not.toBeNull();
});

test("without an address in the settings, answers come back in the CRM", async () => {
  const { app, deal, person } = await withDeal();
  const input = {
    on: { kind: "deal" as const, id: deal.id },
    kind: "out" as const,
    personIds: [person.id],
    text: "Hello",
    replyTo: "camille@moreau.example",
  };
  await app.run(writeEntry, input);
  await app.run(saveSettings, { replyTo: "sales@moreau.example" });
  await app.run(writeEntry, input);
  expect(app.outbox.email.map((email) => email.content)).toMatchObject([
    { reply_to: { email: expect.stringMatching(/^r-[a-z0-9]+\.forgeron\.crm@/) } },
    { reply_to: { email: "sales@moreau.example" } },
  ]);
});

test("an email that comes back says so on the record", async () => {
  const { app, deal, person } = await withDeal();
  const on = { kind: "deal" as const, id: deal.id };
  await app.run(writeEntry, { on, kind: "out", personIds: [person.id], text: "Hello" });
  await app.outbox.email[0]!.bounce();
  expect((await app.run(getRecord, { on }))!.entries[0]!.mailIssue).toBe("bounced");
});

test("an email needs someone with an address", async () => {
  const app = mount();
  const { id } = await app.run(createCompany, { name: "Girard" });
  const eve = await app.run(createPerson, { name: "Eve", companyId: id });
  const on = { kind: "company" as const, id };
  await expect(app.run(writeEntry, { on, kind: "out", text: "Hello" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  await expect(
    app.run(writeEntry, { on, kind: "out", personIds: [eve.id], text: "Hello" }),
  ).rejects.toMatchObject({ message: "Eve has no email address yet." });
});

test("a note does not date the last exchange, an answer ends the wait", async () => {
  const { app, company, deal, person } = await withDeal();
  const on = { kind: "deal" as const, id: deal.id };
  await app.run(writeEntry, { on, kind: "note", text: "They want a second truck." });
  expect((await app.run(getRecord, { on }))!.company.lastAt).toBeNull();
  const asked = await app.seed(activity, {
    kind: "in",
    companyId: company.id,
    dealId: deal.id,
    personIds: [person.id],
    authorId: null,
    title: "Route plan",
    body: "Can you confirm the price?",
    sender: null,
    unproven: false,
    waiting: true,
    before: null,
  });
  const [waiting] = (await app.run(getToday, {})).waiting;
  expect(waiting).toMatchObject({ from: "Nadia Roche", deal: { name: "Alps route" } });
  const answer = { on, kind: "out" as const, personIds: [person.id], text: "Yes" };
  await app.run(writeEntry, { ...answer, answers: asked.id });
  expect((await app.run(getToday, {})).waiting).toEqual([]);
});
