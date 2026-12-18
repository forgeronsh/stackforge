/**
 * The addresses of Forgeron Cloud: always one label under the domain, so that the domain's own
 * certificate (the apex and its first level) covers every one of them.
 *
 * - `console.<domain>`: the developer accounts and the CLI's calls.
 * - `<org>.<domain>`: an Organization's sign-in, where its session lives.
 * - `<app>-<org>.<domain>`: an app of an Organization, `crm-edicia.forgeron.sh`.
 *
 * The hyphen separates the app from the Organization, so neither name has one.
 */

/** The address of the developer console (accounts, devices, Organizations). */
export const CONSOLE = "console";

/** A name an Organization or an app may take: a letter, then letters and digits. */
export const NAME = /^[a-z][a-z0-9]{0,38}$/;

export type Address =
  | { kind: "console" }
  | { kind: "org"; org: string }
  | { kind: "app"; app: string; org: string };

/** Reads a host name under `domain`; `null` for any other address. */
export function addressOf(hostname: string, domain: string): Address | null {
  const suffix = `.${domain}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  if (label === CONSOLE) return { kind: "console" };
  const dash = label.indexOf("-");
  if (dash === -1) return NAME.test(label) ? { kind: "org", org: label } : null;
  const app = label.slice(0, dash);
  const org = label.slice(dash + 1);
  return NAME.test(app) && NAME.test(org) ? { kind: "app", app, org } : null;
}

/** The sign-in address of an Organization. */
export const orgOrigin = (org: string, domain: string) => `https://${org}.${domain}`;

/** The address of an app of an Organization. */
export const appOrigin = (app: string, org: string, domain: string) =>
  `https://${app}-${org}.${domain}`;
