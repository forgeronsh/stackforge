/**
 * The door of the apps' mails, beside the one of their pages (door.ts): a mail that comes for
 * `<box>.<app>-<org>@<domain>` goes to its app's host, and so does what the provider says of the
 * mails that left. Cloudflare's Email Service calls both (`email()` and `queue()` of the platform
 * Worker); nothing here is kept: the App Host accepts a mail once it cannot lose it any more.
 */
import { readAddress, type IncomingMail, type MailAnswer } from "@stackforge/host-core";
import { readMail } from "@stackforge/host-core/mail-read";

import { addressOf } from "./address.ts";
import { placeAt, type Door } from "./door.ts";
import { cloudflareAuth, newsOf, type MailEvent } from "./mail-provider.ts";

/** The app an address is of: its host, and its Organization's. */
async function appBehind(door: Door, label: string) {
  const whole = label.startsWith("x_") ? await door.control?.().mailLabel(label) : label;
  const address = whole ? addressOf(`${whole}.${door.domain}`, door) : null;
  if (address?.kind !== "app") return null;
  const place = await placeAt(door, address.org);
  const installed = place && (await door.orgHost(place.storage).appAt(address.app));
  return place && installed ? door.appHost(`${place.storage}/${installed.app}`) : null;
}

/** A text or an HTML longer than this is cut again by the host, far shorter. */
const BODY_CHARS = 1_000_000;

/** What Email Service hands over of a mail that comes (`ForwardableEmailMessage`). */
export type ComingMail = Pick<ForwardableEmailMessage, "from" | "to" | "raw">;

/** Hands a mail that comes to its app, and says what its sender's server is told. */
async function receiveMail(door: Door, domain: string, message: ComingMail): Promise<MailAnswer> {
  const nobody: MailAnswer = {
    accepted: false,
    later: false,
    reason: "There is no such address.",
  };
  const at = message.to.lastIndexOf("@");
  if (at < 0 || message.to.slice(at + 1).toLowerCase() !== domain) return nobody;
  const local = message.to.slice(0, at);
  const { box, app } = readAddress(local);
  const host = box === "" ? null : await appBehind(door, app);
  if (host === null) return nobody;
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  let mail: IncomingMail | null;
  try {
    mail = await readMail(raw, local, message.from, cloudflareAuth);
  } catch {
    // Too deep or too long to be read: it would be so again.
    mail = null;
  }
  if (mail === null) return { accepted: false, later: false, reason: "This mail is unreadable." };
  return host.receiveMail({
    ...mail,
    text: mail.text?.slice(0, BODY_CHARS) ?? null,
    html: mail.html?.slice(0, BODY_CHARS) ?? null,
  });
}

/**
 * One mail that comes. Refused for good, its sender's server hears why; a failure here, or a
 * mail that may pass later, is thrown: Email Service then asks that server to come back.
 */
export async function onMail(
  message: ComingMail & Pick<ForwardableEmailMessage, "setReject">,
  domain: string | undefined,
  door: Door,
): Promise<void> {
  const answer = await receiveMail(door, domain ?? "", message);
  if (answer.accepted) return;
  if (answer.later) throw new Error(answer.reason);
  message.setReject(answer.reason);
}

/** Tells an app what became of its mail; false when its host knows no such mail (yet). */
async function tellMailEvent(door: Door, event: MailEvent): Promise<boolean> {
  const news = newsOf(event);
  const { sender, messageId } = event.payload ?? {};
  if (news === null) return true;
  if (sender === undefined || messageId === undefined) return false;
  const host = await appBehind(door, readAddress(sender.split("@")[0] ?? "").app);
  return host !== null && (await host.mailEvent(messageId, news));
}

/** How many times an event waits for its mail: it can be faster than what `send()` answers. */
const TRIES = 4;

/** Hears what the queue holds; an event no host knows is dropped in the end, and said so. */
export async function onMailEvents(
  { messages }: Pick<MessageBatch<MailEvent>, "messages">,
  door: Door,
): Promise<void> {
  for (const message of messages) {
    let error = "unknown mail";
    try {
      if (await tellMailEvent(door, message.body)) {
        message.ack();
        continue;
      }
    } catch (thrown) {
      error = String(thrown);
    }
    if (message.attempts < TRIES) {
      message.retry({ delaySeconds: 60 });
      continue;
    }
    const { type } = message.body;
    console.error(
      JSON.stringify({ source: "platform", event: "app.mail_event_lost", type, error }),
    );
    message.ack();
  }
}
