/** An app's mail through its Organization's own server, from an address of the Organization. */
import type { OutgoingMail } from "@stackforge/host-core";

import { mailMessage } from "./mail-message.ts";
import type { AppMailer } from "./mail-queue.ts";
import { SmtpError, sendBySmtp, type MailConnect, type MailSender } from "./smtp.ts";

/** The name of the account's password in the Vault: no secret of an app can have it. */
export const MAIL_PASSWORD = "mail.smtp";

/**
 * Sends from `sender`. The app still receives at `mailbox`, so what answers a mail comes back to
 * it: an address of the app that a mail would have come from is where to reply to it.
 */
export function smtpMailer(
  sender: MailSender,
  app: string,
  password: () => Promise<string | undefined>,
  connect: MailConnect,
  mailbox: AppMailer["mailbox"],
): AppMailer {
  const from = (mail: OutgoingMail): OutgoingMail => {
    const own = mail.from.email.toLowerCase() === sender.email.toLowerCase();
    // `<box>.<app>-<org>@…` receives; `<app>-<org>@…`, of a mail queued before, does not.
    const receives = !own && mail.from.email.split("@")[0]?.includes(".") === true;
    return {
      ...mail,
      from: { ...mail.from, email: sender.email },
      reply_to: mail.reply_to ?? (receives ? { email: mail.from.email } : null),
    };
  };
  return {
    ...(mailbox === undefined ? {} : { mailbox }),
    sender: (fromName) => ({ email: sender.email, name: fromName ?? app }),
    send: async (mail) => {
      const secret = await password();
      if (secret === undefined)
        throw new SmtpError("account", "the password of the mail account is missing", true);
      const recipients = new Set([...mail.to, ...mail.cc, ...mail.bcc].map((box) => box.email));
      const refused = await sendBySmtp(
        connect,
        sender,
        secret,
        [...recipients],
        mailMessage(from(mail)),
      );
      // The server gives the mail no name: what comes back later comes as a mail.
      return { provider: null, refused };
    },
  };
}
