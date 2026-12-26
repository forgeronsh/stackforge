/**
 * Machines without a secret: the service a program runs on (GitHub Actions, GitLab, Microsoft
 * Entra, Kubernetes) signs a token that says what runs, and a machine trusts what its owner wrote
 * down of it. The token is exchanged for a key of one hour (RFC 7523, `client_assertion`).
 *
 * `crates/sf-host/src/trust.rs` holds the same rules in Rust; `fixtures/oidc/machines.json` holds
 * both to the same answers.
 */
import type { Outside } from "./http.ts";
import { audiences, checkToken, described, part, read, readObject, type Claims } from "./oidc.ts";

/** Where a program gives the token of its service, on the address of the Organization. */
export const MACHINE_TOKEN_PATH = "/machines/token";
/** How long the key it gets works, in seconds. */
export const PASS_SECONDS = 60 * 60;
/** The most a request there may weigh. */
export const PASS_BODY_MAX = 16 * 1024;
export const TRUSTS_PER_MACHINE = 20;

/** What a machine trusts: the tokens of `issuer` for `audience` that say every one of `claims`. */
export interface MachineTrust {
  issuer: string;
  /** `null`: the address of the Organization. */
  audience: string | null;
  claims: Record<string, string>;
  /** The id of the repository (`claims` has its name), known from the first token on. */
  pinned: string | null;
}

/**
 * A repository is written by its name, which somebody else may take once it is free. The first
 * token taken tells its id, which counts from then on in place of the name.
 */
const NAMED: Record<string, string> = { repository: "repository_id", project_path: "project_id" };

/** The one claim of a trust that names a repository, and the claim of its id. */
const named = (trust: MachineTrust): [string, string] | null =>
  Object.entries(NAMED).find(([name]) => trust.claims[name] !== undefined) ?? null;

/** Reads where the issuer keeps its keys, or says why it cannot be trusted. */
export async function issuerKeys(
  outside: Outside,
  issuer: string,
): Promise<{ keys: string } | { refused: string }> {
  const path = described(issuer);
  const found = await outside(read(path)).then(readObject, () => null);
  if (found === null) return { refused: `No service that signs tokens answers at ${path}.` };
  if (found.issuer !== issuer)
    return { refused: `This service calls itself ${String(found.issuer)}: give that address.` };
  const keys = found.jwks_uri;
  return typeof keys === "string" && URL.canParse(keys)
    ? { keys }
    : { refused: `What answers at ${path} does not say where its keys are.` };
}

/** The keys at an address; null when they do not read. */
export async function machineKeys(outside: Outside, address: string): Promise<unknown> {
  // Read each time: a key the service took back opens nothing.
  const found = await outside(read(address)).then(readObject, () => null);
  return found?.keys ?? null;
}

/** Who a token says it is from, before anything of it is checked. */
export const issuerOf = (token: string): string | null => {
  const issuer = part(token.split(".")[1] ?? "")?.iss;
  return typeof issuer === "string" ? issuer : null;
};

/** Why `claims` are not what is trusted, or null. */
function unfit(trust: MachineTrust, claims: Claims, home: string): string | null {
  if (!audiences(claims).includes(trust.audience ?? home)) return "audience";
  const [name, id] = named(trust) ?? [];
  // In their order, so that both languages name the same one.
  for (const [claim, wanted] of Object.entries(trust.claims).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const said = claims[claim];
    if (claim === name && id !== undefined && trust.pinned !== null) {
      if (claims[id] !== trust.pinned) return id;
    } else if (claim === name) {
      // GitHub and GitLab take a name in any case, and write it in their own.
      if (typeof said !== "string" || said.toLowerCase() !== wanted.toLowerCase()) return claim;
    } else if (said !== wanted) return claim;
  }
  return null;
}

/**
 * The first of `trusts`, all of one issuer, that a token fits, and the id to remember of its
 * repository; or why there is none: the name of the claim that differs, or what is wrong with it.
 */
export async function trustedBy(
  token: string,
  trusts: readonly MachineTrust[],
  home: string,
  keys: unknown,
  now: number,
): Promise<{ at: number; pinned: string | null } | string> {
  const checked = await checkToken(token, trusts[0]?.issuer ?? "", keys, now, () => true);
  if (typeof checked === "string") return checked;
  const { claims } = checked;
  let why = "issuer";
  for (const [at, trust] of trusts.entries()) {
    const differs = unfit(trust, claims, home);
    if (differs === null) {
      const id = claims[named(trust)?.[1] ?? ""];
      return { at, pinned: trust.pinned ?? (typeof id === "string" ? id : null) };
    }
    why = differs;
  }
  return why;
}
