/**
 * A mail as it goes between servers (RFC 5322, MIME), for the providers that take it whole. Every
 * part is in base64 and every header in ASCII: no server on the way has to change it.
 */
import { toBase64, utf8, type Mailbox, type OutgoingMail } from "@stackforge/host-core";

/** One line of a header: what an app writes never starts another. */
export const line = (text: string) => text.replace(/[\r\n\0]+/g, " ");

const ascii = (text: string) => /^[\x20-\x7e]*$/.test(text);

/** The bytes of UTF-8 in one encoded word, of 75 characters at most (RFC 2047). */
const WORD_BYTES = 45;

/** A text of a header: as it is in ASCII, else in encoded words, never cut inside a character. */
function words(text: string): string {
  if (ascii(text) && !text.includes("=?")) return text;
  const parts: string[] = [""];
  for (const character of text) {
    const last = parts.length - 1;
    if (utf8(parts[last] + character).length > WORD_BYTES) parts.push(character);
    else parts[last] += character;
  }
  return parts.map((part) => `=?utf-8?B?${toBase64(utf8(part))}?=`).join(" ");
}

/** A header, on several lines of 78 characters where it has spaces. */
function header(name: string, value: string): string {
  const lines = [`${name}:`];
  for (const word of value.split(" ")) {
    const last = lines[lines.length - 1] ?? "";
    // A line of spaces only would end the headers for some servers.
    if (word !== "" && last.trim() !== `${name}:` && last.length + word.length > 77)
      lines.push(` ${word}`);
    else lines[lines.length - 1] = `${last} ${word}`;
  }
  return lines.join("\r\n");
}

const box = ({ email, name }: Mailbox): string => {
  if (name === undefined || name === "") return `<${line(email)}>`;
  const shown = words(line(name));
  const quoted = shown.startsWith("=?") ? shown : `"${shown.replace(/["\\]/g, "\\$&")}"`;
  return `${quoted} <${line(email)}>`;
};
const boxes = (all: readonly Mailbox[]) => all.map(box).join(", ");

const base64Lines = (bytes: Uint8Array) => (toBase64(bytes).match(/.{1,76}/g) ?? []).join("\r\n");

const text = (type: string, content: string) =>
  [
    `Content-Type: ${type}; charset=utf-8`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(utf8(content.replace(/\r\n|\r|\n/g, "\r\n"))),
  ].join("\r\n");

/** The name of a file (RFC 2231); servers that read no such one take it from `name`. */
function filename(name: string): { name: string; filename: string } {
  const clean = line(name).replace(/["\\]/g, "_");
  if (ascii(clean)) return { name: `name="${clean}"`, filename: `filename="${clean}"` };
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return {
    name: `name="${words(clean).replaceAll(" ", "\r\n ")}"`,
    filename: `filename*=UTF-8''${encoded}`,
  };
}

function file(f: OutgoingMail["attachments"][number], inline: boolean): string {
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(f.content_type)
    ? f.content_type
    : "application/octet-stream";
  const named = filename(f.filename);
  return [
    `Content-Type: ${type};\r\n ${named.name}`,
    "Content-Transfer-Encoding: base64",
    ...(inline && f.inline_id !== null
      ? [`Content-ID: <${line(f.inline_id).replace(/[<>\s]/g, "")}>`]
      : []),
    `Content-Disposition: ${inline ? "inline" : "attachment"};\r\n ${named.filename}`,
    "",
    base64Lines(f.content),
  ].join("\r\n");
}

/** Several parts as one; one alone stays as it is. */
function parts(kind: "mixed" | "related" | "alternative", all: string[]): string {
  const [only] = all;
  if (all.length === 1 && only !== undefined) return only;
  const mark = `sf_${crypto.randomUUID().replaceAll("-", "")}`;
  return [
    `Content-Type: multipart/${kind}; boundary="${mark}"`,
    "",
    ...all.flatMap((part) => [`--${mark}`, part]),
    `--${mark}--`,
  ].join("\r\n");
}

/** The whole mail. Its hidden recipients are in no header: the envelope alone names them. */
export function mailMessage(mail: OutgoingMail): string {
  // An image is shown by the HTML that names it; without one it is a file like the others.
  const shown = (f: OutgoingMail["attachments"][number]) =>
    mail.html !== null && f.inline_id !== null;
  const bodies = [
    ...(mail.text === null && mail.html !== null ? [] : [text("text/plain", mail.text ?? "")]),
    ...(mail.html === null
      ? []
      : [
          parts("related", [
            text("text/html", mail.html),
            ...mail.attachments.filter(shown).map((f) => file(f, true)),
          ]),
        ]),
  ];
  const domain = mail.from.email.split("@").at(-1) ?? "localhost";
  return [
    header("From", box(mail.from)),
    ...(mail.to.length === 0 ? [] : [header("To", boxes(mail.to))]),
    ...(mail.cc.length === 0 ? [] : [header("Cc", boxes(mail.cc))]),
    ...(mail.reply_to === null ? [] : [header("Reply-To", box(mail.reply_to))]),
    header("Subject", words(line(mail.subject))),
    `Date: ${new Date(mail.at).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${mail.message_id}@${domain}>`,
    ...Object.entries(mail.headers).map(([name, value]) => header(name, words(line(value)))),
    "MIME-Version: 1.0",
    parts("mixed", [
      parts("alternative", bodies),
      ...mail.attachments.filter((f) => !shown(f)).map((f) => file(f, false)),
    ]),
    "",
  ].join("\r\n");
}
