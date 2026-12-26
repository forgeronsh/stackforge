/**
 * An assistant the company approved (Claude, an editor): the company's service signs who the
 * person is and which application asks, and the assistant exchanges that for a token of the MCP
 * address, with no consent screen (Identity Assertion JWT Authorization Grant, "ID-JAG", on
 * RFC 7523; the MCP extension "enterprise-managed authorization").
 *
 * The draft asks for applications that authenticate themselves. Claude does not: it is known by
 * its public description. So an approval opens one exchange only, and is for this address alone.
 *
 * `crates/sf-host/src/approval.rs` holds the same rules in Rust; `fixtures/oidc/approval.json`
 * holds both to the same answers.
 */
import type { Outside } from "./http.ts";
import {
  audiences,
  checkToken,
  part,
  personIn,
  read,
  readObject,
  SKEW,
  type CompanyClient,
  type CompanyPerson,
  type IdentityRefusal,
} from "./oidc.ts";

/** The grant an approval is presented with, and the profile of it a server says it takes. */
export const APPROVAL_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
export const APPROVAL_PROFILE = "urn:ietf:params:oauth:grant-profile:id-jag";
/** What its header says it is: an identity token of a sign-in is never taken for one. */
const TYPE = "oauth-id-jag+jwt";

/** What the company approved. */
export interface Approval {
  person: CompanyPerson;
  /** Its own id: it is taken once. */
  id: string;
  /** Until when somebody could present it again, in seconds. */
  until: number;
}

/** Who asks, and for what: the MCP address and its origin. */
export interface Asks {
  client: string;
  issuer: string;
  resource: string;
}

/** Reads the keys of the company, then the approval; null when the keys do not read. */
export async function companyApproval(
  outside: Outside,
  token: string,
  company: CompanyClient,
  asks: Asks,
  now: number,
): Promise<Approval | IdentityRefusal | null> {
  // Nobody makes this host call the company with a token that does not even name it.
  if (part(token.split(".")[1] ?? "")?.iss !== company.service.issuer) return "issuer";
  // Read each time: a key the service took back approves nothing.
  const found = await outside(read(company.service.keys)).then(readObject, () => null);
  return found && checkApproval(token, company, asks, found.keys, now);
}

/** What a token approves, or why it is not taken. */
export async function checkApproval(
  token: string,
  company: CompanyClient,
  asks: Asks,
  keys: unknown,
  now: number,
): Promise<Approval | IdentityRefusal> {
  const checked = await checkToken(token, company.service.issuer, keys, now, (claims) => {
    // For others too, one of them could present it here.
    const all = audiences(claims);
    return all.length === 1 && all[0] === asks.issuer;
  });
  if (typeof checked === "string") return checked;
  const { claims } = checked;
  if (String(part(token.split(".")[0] ?? "")?.typ).toLowerCase() !== TYPE) return "type";
  if (claims.client_id !== asks.client) return "client";
  const { resource, jti, exp } = claims;
  const all: unknown[] = Array.isArray(resource) ? resource : [resource];
  if (resource !== undefined && !all.includes(asks.resource) && !all.includes(asks.issuer))
    return "resource";
  if (typeof jti !== "string" || jti === "" || jti.length > 255) return "id";
  const person = personIn(checked, company, now);
  return typeof person === "string"
    ? person
    : { person, id: jti, until: Math.floor(Number(exp)) + SKEW };
}
