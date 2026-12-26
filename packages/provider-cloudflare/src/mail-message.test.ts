import { readMail } from "@stackforge/host-core/mail-read";
import type { OutgoingMail } from "@stackforge/host-core";
import { describe, expect, it } from "vitest";

import { mailMessage } from "./mail-message.ts";
import { noSuchAddress } from "./smtp.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const MAIL: OutgoingMail = {
  message_id: "eml_1",
  at: "2026-12-25T10:00:00Z",
  from: { email: "help@acme.test", name: 'Aide "Éclair" 🚲 du service après-vente de la maison' },
  to: [{ email: "lea@client.test", name: 'Léa "L", M.' }, { email: "max@client.test" }],
  cc: [{ email: "zoe@client.test" }],
  bcc: [{ email: "hidden@client.test" }],
  reply_to: { email: "r-1.helpdesk-acme@mail.test" },
  subject: `Votre demande n° 12\r\nBcc: evil@evil.test ${"très ".repeat(40)}longue`,
  text: "Bonjour,\n.\nÀ bientôt 👋",
  html: '<p>Bonjour <img src="cid:logo"></p>',
  attachments: [
    { filename: "logo.png", content_type: "image/png", content: bytes("PNG"), inline_id: "logo" },
    {
      filename: "Relevé d'août.pdf",
      content_type: "a\r\nb",
      content: bytes("PDF"),
      inline_id: null,
    },
  ],
  tag: null,
  headers: { "In-Reply-To": "<a@b.test>", References: Array(30).fill("<a@b.test>").join(" ") },
  request_id: null,
  actor: { kind: "none", id: null },
};
const read = (mail: OutgoingMail) =>
  readMail(bytes(mailMessage(mail)), "x", null, () => ({ spf: "", dkim: "", dmarc: "" }));

describe("a mail as it goes between servers", () => {
  it("is read back as it was written, and names no hidden recipient", async () => {
    const raw = mailMessage(MAIL);
    expect(raw).not.toMatch(/hidden|[^\x20-\x7e\r\n]|[^\r]\n/);
    expect(Math.max(...raw.split("\r\n").map((l) => l.length))).toBeLessThan(200);
    const mail = await read(MAIL);
    expect(mail).toMatchObject({
      from: MAIL.from,
      to: MAIL.to,
      cc: MAIL.cc,
      replyTo: MAIL.reply_to,
      subject: MAIL.subject.replace("\r\n", " "),
      html: MAIL.html,
      headers: { "message-id": "<eml_1@acme.test>", references: MAIL.headers["References"] },
    });
    expect(mail?.text?.trim()).toBe(MAIL.text);
    expect(mail?.headers).not.toHaveProperty("bcc");
    expect(
      mail?.attachments.map((f) => [f.filename, f.contentType, f.inlineId, f.content.length]),
    ).toEqual([
      ["logo.png", "image/png", "logo", 3],
      ["Relevé d'août.pdf", "application/octet-stream", null, 3],
    ]);
  });

  it("is one part when it is a text alone", async () => {
    const plain = { ...MAIL, html: null, attachments: [], reply_to: null, cc: [] };
    expect(mailMessage(plain)).not.toContain("multipart");
    expect((await read(plain))?.text?.trim()).toBe(MAIL.text);
  });
});

it("an answer that names a missing address is told from any other refusal", () => {
  const missing = ["550 5.1.1 <a@b.test> unknown", "550-5.1.10 null MX"];
  const others = ["554 5.7.1 spam", "553 5.1.8 bad sender", "550 blocked by 15.1.1.1"];
  expect([...missing, ...others].filter(noSuchAddress)).toEqual(missing);
});
