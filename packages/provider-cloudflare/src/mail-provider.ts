/** What Cloudflare's Email Service says of a mail, in the words of the hosts. */
import type { MailAuth, MailNews } from "@stackforge/host-core";

/** The server that checked who sends, as it signs its `Authentication-Results`. */
const CHECKER = "mx.cloudflare.net";

/**
 * What Cloudflare found of the sender. Its line is the first: any other came with the mail, and
 * says what its author wants. DMARC counts for the domain shown as the sender's, no other.
 */
export function cloudflareAuth(
  headers: readonly { key: string; value: string }[],
  from: { email: string },
): MailAuth {
  const auth: MailAuth = { spf: "none", dkim: "none", dmarc: "none" };
  const line = headers.find(({ key }) => key === "authentication-results")?.value ?? "";
  const [server = "", ...results] = line.replace(/\([^()]*\)/g, " ").split(";");
  if (server.trim().split(/\s/)[0]?.toLowerCase() !== CHECKER) return auth;
  for (const result of results) {
    const [first = "", ...properties] = result.trim().toLowerCase().split(/\s+/);
    const [method, value = ""] = first.split("=");
    if (method !== "spf" && method !== "dkim" && method !== "dmarc") continue;
    if (method === "dmarc") {
      const domain = from.email.toLowerCase().split("@").at(-1);
      const same = properties.includes(`header.from=${domain}`);
      auth.dmarc = value === "pass" && !same ? "fail" : value;
      // One of several signatures is enough.
    } else if (auth[method] !== "pass") auth[method] = value;
  }
  return auth;
}

/** What Email Service's event subscription puts on the queue, as far as it is read here. */
export interface MailEvent {
  type: string;
  payload?: {
    /** What `send()` answered for this mail. */
    messageId?: string;
    sender?: string;
    recipient?: string;
    delivery?: { smtpResponse?: string };
    bounce?: { type?: string; reason?: string };
    rejection?: { reason?: string };
  };
}

const EVENT = "cf.email.sending.message.";

/** What an event says of its mail; null for one this version does not know. */
export function newsOf({ type, payload }: MailEvent): MailNews | null {
  if (!type.startsWith(EVENT)) return null;
  const said = payload?.delivery?.smtpResponse ?? payload?.bounce?.reason;
  const reason = (said ?? payload?.rejection?.reason)?.slice(0, 500) ?? null;
  const news = (status: MailNews["status"]): MailNews => ({
    status,
    reason,
    email: payload?.recipient?.toLowerCase(),
  });
  switch (type.slice(EVENT.length)) {
    case "delivered":
      return { ...news("delivered"), reason: null };
    case "deferred":
      return news("delayed");
    case "bounced":
      // A soft one was tried until the provider gave up: the address may well exist.
      return news(payload?.bounce?.type === "hard" ? "bounced" : "failed");
    case "rejected":
      return news(payload?.rejection?.reason === "suppressed" ? "blocked" : "failed");
    case "failed":
      return news("failed");
    case "complained":
      return news("complained");
    default:
      return null;
  }
}
