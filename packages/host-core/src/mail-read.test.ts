import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromBase64, utf8 } from "./bytes.ts";
import type { Mailbox } from "./mail-in.ts";
import { readMail } from "./mail-read.ts";

const text = (name: string) =>
  readFileSync(new URL(`../../../fixtures/mail-raw/${name}`, import.meta.url), "utf8");
/** The lines of a mail end with CR and LF between servers; the repository keeps LF alone. */
const file = (name: string) => utf8(text(name).replaceAll("\n", "\r\n"));

interface Case {
  file: string;
  mail: {
    from: Mailbox;
    to: Mailbox[];
    cc: Mailbox[];
    reply_to: Mailbox | null;
    subject: string;
    text: string | null;
    html: string | null;
    headers: Record<string, string>;
    attachments: {
      filename: string | null;
      content_type: string;
      content: string;
      inline_id: string | null;
    }[];
  } | null;
}

const AUTH = { spf: "none", dkim: "none", dmarc: "pass" };

describe("a mail as it goes between servers", () => {
  const cases = JSON.parse(text("cases.json")) as Case[];
  // The Rust host replays the same ones (crates/sf-host/src/mail_in.rs).
  it.each(cases)("$file", async ({ file: name, mail }) => {
    const raw = file(name);
    const read = await readMail(raw, "support.helpdesk-acme+paris", "a@example.com", () => AUTH);
    const { headers = {}, text: words = null, html = null, ...rest } = read ?? {};
    const expected = mail && {
      box: "support",
      tag: "paris",
      envelopeFrom: "a@example.com",
      from: mail.from,
      to: mail.to,
      cc: mail.cc,
      replyTo: mail.reply_to,
      subject: mail.subject,
      auth: AUTH,
      attachments: mail.attachments.map((f) => ({
        filename: f.filename,
        contentType: f.content_type,
        content: fromBase64(f.content),
        inlineId: f.inline_id,
      })),
      size: raw.length,
    };
    expect(read && rest).toEqual(expected);
    expect([words?.trim(), html?.trim()]).toEqual([
      mail?.text ?? undefined,
      mail?.html ?? undefined,
    ]);
    expect(headers).toMatchObject(mail?.headers ?? {});
  });
});
