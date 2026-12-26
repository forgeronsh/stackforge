/**
 * Sign-in with the company's own accounts (OpenID Connect Core 1.0, code flow with PKCE): what
 * the service says of itself, the way there and back, and the checks of the identity token.
 *
 * `crates/sf-host/src/oidc.rs` holds the same rules in Rust; `fixtures/oidc/` holds both to the
 * same answers.
 */
import { utf8 } from "./bytes.ts";
import type { Outside, OutsideReply } from "./http.ts";
import { authorizeAddress, codeCall, readTokens, type OAuthService } from "./oauth.ts";

/** Where people come back from their company's service, on the sign-in address. */
export const COMPANY_PATH = "/company/callback";

const GOOGLE = "https://accounts.google.com";
const MICROSOFT = /^https:\/\/login\.microsoftonline\.(?:com|us)\/[^/]+\/v2\.0$/;
/** How far the clocks of the service and of this host may be apart, in seconds. */
export const SKEW = 60;

/** What a service says of itself (OpenID Connect Discovery 1.0). */
export interface CompanyService {
  issuer: string;
  authorize: string;
  token: string;
  /** Where its keys are. */
  keys: string;
  /** How it takes the secret. */
  auth: "body" | "basic";
}

/** The service, and the application the Organization declared there. */
export interface CompanyClient {
  service: CompanyService;
  id: string;
  /** Google: the Workspace whose accounts sign in. */
  domain: string | null;
}

/** Who the company vouches for. */
export interface CompanyPerson {
  /** Theirs for good, at this issuer. */
  subject: string;
  /** Their address, when the company proved it is theirs. */
  email: string | null;
  name: string | null;
  /** When they signed in there, in seconds. */
  at: number;
}

/** Why an identity token is not taken. */
export type IdentityRefusal =
  | "malformed"
  | "algorithm"
  | "key"
  | "signature"
  | "issuer"
  | "audience"
  | "time"
  | "nonce"
  | "subject"
  | "directory"
  | "type"
  | "client"
  | "resource"
  | "id";

export type CompanyAnswer =
  | { ok: true; person: CompanyPerson }
  /** `unreachable`: later may be better. `refused`: the service gave nothing for this code. */
  | { ok: false; reason: "unreachable" | "refused" | "identity"; why: string };

/** What a token says. */
export type Claims = Record<string, unknown>;

const object = (value: unknown): Claims | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Claims) : null;

export function readObject(reply: OutsideReply): Claims | null {
  if (reply.status !== 200) return null;
  try {
    return object(JSON.parse(new TextDecoder().decode(reply.body)));
  } catch {
    return null;
  }
}

/** A plain read of a JSON address. */
export const read = (url: string) => ({
  url,
  method: "GET",
  headers: [{ name: "accept", value: "application/json" }],
  body: null,
});

/** The name people know a service by; null for one of the company's own. */
export function companyName(issuer: string): string | null {
  if (issuer === GOOGLE) return "Google";
  return MICROSOFT.test(issuer) ? "Microsoft" : null;
}

/** Why this issuer, with this domain, would let in more people than the company's; or null. */
export function refusedIssuer(issuer: string, domain: string | null): string | null {
  if (issuer === GOOGLE)
    return domain === null || !/^[a-z0-9.-]+\.[a-z]+$/.test(domain)
      ? "Google signs in anyone with an account: give the main domain of your Workspace too (example.com)."
      : null;
  if (domain !== null)
    return "A domain goes with Google only: this issuer is your company's alone.";
  if (
    /^https:\/\/login\.microsoftonline\.[a-z]+\/(?:common|organizations|consumers)(?:\/|$)/.test(
      issuer,
    )
  )
    return "This Microsoft address signs in the accounts of every company: write the id of your tenant in it.";
  return null;
}

/** Where an issuer says what it is. */
export const described = (issuer: string) =>
  `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;

/** Reads what the service says of itself. */
export async function discover(
  outside: Outside,
  issuer: string,
): Promise<CompanyService | { refused: string }> {
  const path = described(issuer);
  const found = await outside(read(path)).then(readObject, () => null);
  if (found === null) return { refused: `Nothing that signs people in answers at ${path}.` };
  if (found.issuer !== issuer)
    return { refused: `This service calls itself ${String(found.issuer)}: give that address.` };
  const [authorize, token, keys] = ["authorization_endpoint", "token_endpoint", "jwks_uri"].map(
    (name) => {
      const url = found[name];
      return typeof url === "string" && URL.canParse(url) && /^https?:/.test(url) ? url : null;
    },
  );
  if (!authorize || !token || !keys)
    return { refused: `What answers at ${path} does not say how to sign people in.` };
  const auths = found.token_endpoint_auth_methods_supported;
  const body = Array.isArray(auths) && !auths.includes("client_secret_basic");
  return { issuer, authorize, token, keys, auth: body ? "body" : "basic" };
}

function asOAuth({ service, id, domain }: CompanyClient, secret: string, nonce: string) {
  return {
    authorize: service.authorize,
    token: service.token,
    client: { id, secret, auth: service.auth },
    url: "",
    hosts: [],
    scopes: ["openid", "email", "profile"],
    params: { nonce, hd: domain ?? "" },
    namesScopes: false,
  } satisfies OAuthService;
}

/** Where a person signs in at their company. `challenge`: the S256 of the verifier kept here. */
export const companyAddress = (
  client: CompanyClient,
  ask: { redirect: string; state: string; nonce: string; challenge: string },
): string => authorizeAddress(asOAuth(client, "", ask.nonce), { scopes: [], ...ask });

/** A person comes back with a code: who the company says they are. `now` in seconds. */
export async function companyPerson(
  outside: Outside,
  client: CompanyClient,
  secret: string,
  given: { code: string; verifier: string; nonce: string; redirect: string },
  now: number,
): Promise<CompanyAnswer> {
  const { service } = client;
  let keys: Claims | null;
  let identity: string | null;
  try {
    const reply = await outside(codeCall(asOAuth(client, secret, given.nonce), given));
    const answer = readTokens(reply, now * 1000);
    if (!answer.ok) return { ok: false, reason: "refused", why: answer.code };
    identity = answer.tokens.identity;
    // Read each time: a key the service took back signs nobody in.
    keys = readObject(await outside(read(service.keys)));
  } catch (error) {
    return { ok: false, reason: "unreachable", why: String(error) };
  }
  if (keys === null) return { ok: false, reason: "unreachable", why: "its keys do not read" };
  const checked = await checkIdentity(identity ?? "", client, given.nonce, keys.keys, now);
  return typeof checked === "string"
    ? { ok: false, reason: "identity", why: checked }
    : { ok: true, person: checked };
}

interface Algorithm {
  kty: string;
  key: { name: string; hash?: string; namedCurve?: string };
  check: { name: string; hash?: string; saltLength?: number };
}

/** The signatures taken. Never `none`, nor one made with the client's own secret. */
const ALGORITHMS = new Map<unknown, Algorithm>([
  [
    "RS256",
    {
      kty: "RSA",
      key: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      check: { name: "RSASSA-PKCS1-v1_5" },
    },
  ],
  [
    "PS256",
    {
      kty: "RSA",
      key: { name: "RSA-PSS", hash: "SHA-256" },
      check: { name: "RSA-PSS", saltLength: 32 },
    },
  ],
  [
    "ES256",
    {
      kty: "EC",
      key: { name: "ECDSA", namedCurve: "P-256" },
      check: { name: "ECDSA", hash: "SHA-256" },
    },
  ],
  ["EdDSA", { kty: "OKP", key: { name: "Ed25519" }, check: { name: "Ed25519" } }],
]);

function bytesOf(part: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  try {
    const binary = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** One of the first two parts of a token, as it reads; it proves nothing. */
export function part(text: string): Claims | null {
  const bytes = bytesOf(text);
  try {
    return bytes && object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch {
    return null;
  }
}

/** A public key as a service writes it (RFC 7517). */
interface Jwk {
  kty?: string;
  crv?: string;
  n?: string;
  e?: string;
  x?: string;
  y?: string;
}

/** The one key of `keys` that can have signed; null for none, or when several could have. */
function keyFor(keys: unknown, header: Claims, kty: string): Jwk | null {
  const fit = (Array.isArray(keys) ? keys : []).map(object).filter((key) => {
    if (key === null || key.kty !== kty || (key.use ?? "sig") !== "sig") return false;
    if ((key.alg ?? header.alg) !== header.alg) return false;
    return header.kid === undefined || key.kid === header.kid;
  });
  return fit.length === 1 ? (fit[0] as Jwk) : null;
}

/** What a token says, once its signature, its issuer and its times are checked. */
export async function checkToken(
  token: string,
  issuer: string,
  keys: unknown,
  now: number,
  audience: (claims: Claims) => boolean,
): Promise<{ claims: Claims; iat: number } | IdentityRefusal> {
  const [head = "", body = "", sealed = "", ...more] = token.split(".");
  const header = part(head);
  const claims = part(body);
  const signature = bytesOf(sealed);
  if (header === null || claims === null || signature === null || more.length > 0)
    return "malformed";
  const algorithm = ALGORITHMS.get(header.alg);
  // `crit` names what a reader has to know of: nothing here does.
  if (algorithm === undefined || header.crit !== undefined) return "algorithm";
  const jwk = keyFor(keys, header, algorithm.kty);
  if (jwk === null) return "key";
  let genuine: boolean;
  try {
    const { kty, crv, n, e, x, y } = jwk;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty, crv, n, e, x, y },
      algorithm.key,
      false,
      ["verify"],
    );
    const bits = (key.algorithm as { modulusLength?: number }).modulusLength;
    if (bits !== undefined && bits < 2048) return "key";
    const signed = new Uint8Array(utf8(`${head}.${body}`));
    genuine = await crypto.subtle.verify(algorithm.check, key, signature, signed);
  } catch {
    return "key";
  }
  if (!genuine) return "signature";
  if (claims.iss !== issuer) return "issuer";
  if (!audience(claims)) return "audience";
  const { exp, iat, nbf } = claims;
  if (typeof exp !== "number" || exp <= now - SKEW) return "time";
  if (typeof iat !== "number" || iat > now + SKEW) return "time";
  if (nbf !== undefined && !(typeof nbf === "number" && nbf <= now + SKEW)) return "time";
  return { claims, iat };
}

export const audiences = ({ aud }: Claims): unknown[] => (Array.isArray(aud) ? aud : [aud]);

/** Who an identity token names, or why it is not taken. */
export async function checkIdentity(
  token: string,
  client: CompanyClient,
  nonce: string,
  keys: unknown,
  now: number,
): Promise<CompanyPerson | IdentityRefusal> {
  const checked = await checkToken(token, client.service.issuer, keys, now, (claims) => {
    const all = audiences(claims);
    const party = all.length > 1 || claims.azp !== undefined;
    return all.includes(client.id) && (!party || claims.azp === client.id);
  });
  if (typeof checked === "string") return checked;
  if (checked.claims.nonce !== nonce) return "nonce";
  return personIn(checked, client, now);
}

/** The person whom a checked token of the company names. */
export function personIn(
  { claims, iat }: { claims: Claims; iat: number },
  { service: { issuer }, domain }: CompanyClient,
  now: number,
): CompanyPerson | IdentityRefusal {
  const signedIn = claims.auth_time;
  const microsoft = MICROSOFT.test(issuer);
  // `sub` changes with the application at Microsoft; `oid` is the person's in the tenant.
  const subject = microsoft ? claims.oid : claims.sub;
  if (typeof subject !== "string" || subject === "" || subject.length > 255) return "subject";
  if (issuer === GOOGLE && claims.hd !== domain) return "directory";
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  // Microsoft's `email` is what anyone wrote there. The sign-in name is on a domain the tenant
  // proved, but for a guest, whom another directory names.
  const proven = microsoft
    ? claims.idp === undefined && text(claims.preferred_username)
    : (claims.email_verified === true || claims.email_verified === "true") && text(claims.email);
  return {
    subject,
    email: proven && /^[^\s@]{1,64}@[^\s@]{1,255}$/.test(proven) ? proven : null,
    name: text(claims.name)?.trim().slice(0, 100) || null,
    at: Math.floor(Math.min(now, typeof signedIn === "number" ? signedIn : iat)),
  };
}
