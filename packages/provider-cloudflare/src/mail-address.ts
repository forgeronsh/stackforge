/**
 * The addresses of the apps' mails: `<app>-<org>@<domain>` to write from, `<box>.<app>-<org>@…`
 * to receive, the label the same as in the address of the app's pages (address.ts).
 */
import { sha256 } from "@stackforge/host-core";

/** The part of an address before the `@` holds this many characters (RFC 5321). */
const LOCAL_MAX = 64;
/** The name of a reply address: `r-` and its secret of 20 characters. */
const REPLY_BOX = 22;

/**
 * What stands for a label too long for the address of a mail: `_` is in no label, so it is never
 * read as one. The control plane knows the label behind it.
 */
export const mailCode = (label: string): string => `x_${sha256(label).slice(7, 23)}`;

/** The address `box` of the app at `label` (`helpdesk-acme`), or the one it writes from. */
export function mailAddress(box: string | null, label: string, domain: string): string {
  if (box === null) return `${label}@${domain}`;
  const whole = `${box}.${label}`;
  return `${whole.length <= LOCAL_MAX ? whole : `${box}.${mailCode(label)}`}@${domain}`;
}

/** Whether an address of these boxes, or a reply to them, needs the code of its label. */
export const needsMailCode = (boxes: readonly string[], label: string): boolean =>
  boxes.length > 0 &&
  Math.max(REPLY_BOX, ...boxes.map((box) => box.length)) + 1 + label.length > LOCAL_MAX;
