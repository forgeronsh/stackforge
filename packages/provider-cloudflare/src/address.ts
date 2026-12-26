/**
 * The addresses of Forgeron Cloud: always one label under the domain, so that the domain's own
 * certificate (the apex and its first level) covers every one of them.
 *
 * - `<org>.<domain>`: an Organization's sign-in, where its session lives.
 * - `<app>-<org>.<domain>`: an app of an Organization, `crm-edicia.forgeron.run`.
 * - `<org>--<instance>.<domain>` and `<app>-<org>--<instance>.<domain>`: the same, for an
 *   instance the Organization opened beside its main one, `crm-moreau--lyon.forgeron.run`.
 * - `<app>-public-<org>.<domain>`: what an app opens to anyone, on an origin of its own: a page
 *   there never acts with the session of a member.
 * - `console.<console domain>`: the developer accounts and the CLI's calls. Its domain can be
 *   another one, so that no page of an Organization's app is on the same site as the console.
 *
 * An address under a former domain only leads to the same one under the current domain.
 *
 * One hyphen separates the app from the Organization and two the Organization from its instance,
 * so none of these names has one.
 */

/** The address of the developer console (accounts, devices, Organizations). */
export const CONSOLE = "console";

/** A name an Organization or an app may take: a letter, then letters and digits. */
export const NAME = /^[a-z][a-z0-9]{0,38}$/;

/** A name an instance may take beside the main one, which has none. */
const INSTANCE_NAME = /^[a-z0-9]{1,20}$/;

/** Stands between the app and the Organization in a public address. */
const PUBLIC = "public-";

/** The name of a server elsewhere, such as `smtp.example.com`: never an IP address. */
export const HOST_NAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** A label of an address holds this many characters (DNS). */
export const LABEL_MAX = 63;

/** What one instance of an Organization goes by. */
export interface Place {
  /** The Organization, whose name its apps are sealed for: `moreau`. */
  organization: string;
  /** Its label in addresses: `moreau` for the main instance, `moreau--lyon` for another. */
  address: string;
  /**
   * Its name in storage: its objects, the keys of its Vault and backups, and where these are
   * kept derive from it, so it never changes. The Organization's name for the main instance,
   * the instance's own id (`inst_…`) for another.
   */
  storage: string;
}

/** The main instance of an Organization: its name is all three. */
export const mainPlace = (organization: string): Place => ({
  organization,
  address: organization,
  storage: organization,
});

/** The Organization and the instance (`null`: the main one) an address label names. */
export function readPlace(label: string): { organization: string; instance: string | null } | null {
  const [organization = "", instance, ...more] = label.split("--");
  if (!NAME.test(organization) || more.length > 0) return null;
  if (instance === undefined) return { organization, instance: null };
  return INSTANCE_NAME.test(instance) ? { organization, instance } : null;
}

/** What the main instance goes by where instances are named; no other takes it. */
export const MAIN_INSTANCE = "main";

/** The name of the instance at an address label: `lyon` in `moreau--lyon`, or `main`. */
export const instanceOf = (address: string) => readPlace(address)?.instance ?? MAIN_INSTANCE;

/** The domains Forgeron Cloud answers under. */
export interface Domains {
  /** The Organizations and their apps. */
  domain: string;
  /** The console; absent, the Organizations' domain. */
  consoleDomain?: string;
  /** Where the Organizations were before. */
  formerDomains?: readonly string[];
}

export const consoleDomainOf = (domains: Domains) => domains.consoleDomain ?? domains.domain;

/** Whether a name is one of the platform's domains, or under one: never an Organization's own. */
export const ofPlatform = (host: string, domains: Domains) =>
  [domains.domain, consoleDomainOf(domains), ...(domains.formerDomains ?? [])].some(
    (d) => host === d || host.endsWith(`.${d}`),
  );

/** The address of the console, `https://console.forgeron.sh`. */
export const consoleOrigin = (domains: Domains) => `https://${CONSOLE}.${consoleDomainOf(domains)}`;

/** Where `org` is said below, it is the label of an instance: `moreau`, or `moreau--lyon`. */
export type Address =
  | { kind: "console" }
  /** The Organizations' domain itself, which has no page of its own beside the console's. */
  | { kind: "apex" }
  /** An Organization's address of before: `hostname` is the one that replaces it. */
  | { kind: "moved"; org: string; hostname: string }
  | { kind: "org"; org: string }
  | { kind: "app"; app: string; org: string }
  | { kind: "public"; app: string; org: string };

/** Reads a host name under the platform's domains; `null` for any other address. */
export function addressOf(hostname: string, domains: Domains): Address | null {
  const { domain } = domains;
  const consoleDomain = consoleDomainOf(domains);
  if (hostname === `${CONSOLE}.${consoleDomain}`) return { kind: "console" };
  if (hostname === domain && consoleDomain !== domain) return { kind: "apex" };
  const here = under(hostname, domain);
  if (here !== null) return here;
  for (const former of domains.formerDomains ?? []) {
    const there = former === domain ? null : under(hostname, former);
    if (there === null) continue;
    const label = hostname.slice(0, -former.length - 1);
    return { kind: "moved", org: there.org, hostname: `${label}.${domain}` };
  }
  return null;
}

/** The Organization or the app a host name under `domain` is of. */
function under(
  hostname: string,
  domain: string,
): Extract<Address, { kind: "org" | "app" | "public" }> | null {
  const suffix = `.${domain}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  // Never an Organization's, under any domain: nothing there may pass for the console.
  if (label === CONSOLE) return null;
  if (readPlace(label) !== null) return { kind: "org", org: label };
  const dash = label.indexOf("-");
  const app = label.slice(0, dash);
  const org = label.slice(dash + 1);
  if (dash > 0 && NAME.test(app) && org.startsWith(PUBLIC)) {
    const place = org.slice(PUBLIC.length);
    return readPlace(place) === null ? null : { kind: "public", app, org: place };
  }
  return dash > 0 && NAME.test(app) && readPlace(org) !== null ? { kind: "app", app, org } : null;
}

/** The page of the sign-in address where an approval is signed. */
export const APPROVE_PATH = "/approve";

/** The sign-in address of an Organization. */
export const orgOrigin = (org: string, domain: string) => `https://${org}.${domain}`;

/** The address name an app gets by default: `crm` for `moreau.crm`, `mycrm` for `moreau.my-crm`. */
export const defaultAddress = (app: string) => app.slice(app.indexOf(".") + 1).replaceAll("-", "");

/** The origin of what an app opens to its guests and to anyone. */
export const publicOrigin = (app: string, org: string, domain: string) =>
  `https://${app}-${PUBLIC}${org}.${domain}`;

/** The address of an app of an Organization. */
export const appOrigin = (app: string, org: string, domain: string) =>
  `https://${app}-${org}.${domain}`;

/** The network an address is of: a home or a phone has a whole /64 of IPv6 to itself. */
export function networkOf(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const first = groups(head);
  const last = tail === undefined ? [] : groups(tail);
  const zeros = Array<string>(Math.max(0, 8 - first.length - last.length)).fill("0");
  return [...first, ...zeros, ...last]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}
