/** Reads a mail as it goes between servers. The same as `IncomingMail::read` of `sf-host`. */
import PostalMime, { type Address } from "postal-mime";

import { readAddress, type IncomingMail, type Mailbox, type MailAuth } from "./mail-in.ts";

const mailboxes = (addresses: readonly Address[] = []): Mailbox[] =>
  addresses
    .flatMap((a) => a.group ?? [a])
    .flatMap(({ address, name }) =>
      address ? [{ email: address, ...(name ? { name } : {}) }] : [],
    );

/**
 * The mail written to the part `local` of an address; null when it has no single sender. `auth`
 * says what the sender's domain proved, from the mail's headers in their order.
 */
export async function readMail(
  raw: Uint8Array,
  local: string,
  envelopeFrom: string | null,
  auth: (headers: readonly { key: string; value: string }[], from: Mailbox) => MailAuth,
): Promise<IncomingMail | null> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const [from, ...others] = mailboxes(mail.from ? [mail.from] : []);
  // With two, a reader could show another sender than the one the domain was checked for.
  if (from === undefined || others.length > 0) return null;
  if (mail.headers.filter(({ key }) => key === "from").length > 1) return null;
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const { key, value } of mail.headers) headers[key] ??= value;
  const { box, tag } = readAddress(local);
  return {
    box,
    tag,
    envelopeFrom,
    from,
    to: mailboxes(mail.to),
    cc: mailboxes(mail.cc),
    replyTo: mailboxes(mail.replyTo)[0] ?? null,
    subject: mail.subject ?? "",
    text: mail.text ?? null,
    html: mail.html ?? null,
    headers: { ...headers },
    auth: auth(mail.headers, from),
    attachments: mail.attachments.map((file) => ({
      filename: file.filename,
      contentType: file.mimeType,
      content: new Uint8Array(file.content as ArrayBuffer),
      inlineId: file.contentId?.replace(/^<|>$/g, "") ?? null,
    })),
    size: raw.length,
  };
}
