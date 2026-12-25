/**
 * A company's sign-in service, as far as OpenID Connect goes: it says where it is, gives one
 * identity token per code, and publishes its key. A code is what a test wants to be said.
 */
import { toBase64Url, type Outside } from "@stackforge/host-core";

export const COMPANY_ISSUER = "https://id.acme.example";
export const COMPANY_CLIENT = { id: "stackforge", secret: "company-secret" };

/** What the person proved there, and the way they came. */
export interface CompanyCode {
  nonce: string;
  challenge: string;
  redirect: string;
  claims: Record<string, unknown>;
}

type Claims = CompanyCode["claims"];

const utf8 = (text: string) => new TextEncoder().encode(text);
const part = (value: unknown) => toBase64Url(utf8(JSON.stringify(value)));

export function companyService(): Outside {
  const used = new Set<string>();
  const key = crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]) as Promise<CryptoKeyPair>;

  const identity = async ({ nonce, claims }: Pick<CompanyCode, "claims"> & { nonce?: string }) => {
    const now = Math.floor(Date.now() / 1000);
    const said = { iss: COMPANY_ISSUER, aud: COMPANY_CLIENT.id, iat: now, exp: now + 60, nonce };
    // What approves an application says that it is one.
    const typ = claims.client_id === undefined ? "JWT" : "oauth-id-jag+jwt";
    const signed = `${part({ alg: "ES256", kid: "k", typ })}.${part({ ...said, ...claims })}`;
    const by = { name: "ECDSA", hash: "SHA-256" };
    const seal = await crypto.subtle.sign(by, (await key).privateKey, utf8(signed));
    return `${signed}.${toBase64Url(new Uint8Array(seal))}`;
  };

  const token = async (form: URLSearchParams, authorization: string | undefined) => {
    const code = form.get("code") ?? "";
    const given = JSON.parse(code) as CompanyCode;
    const proof = await crypto.subtle.digest("SHA-256", utf8(form.get("code_verifier") ?? ""));
    const basic = `Basic ${btoa(`${COMPANY_CLIENT.id}:${COMPANY_CLIENT.secret}`)}`;
    if (authorization !== basic) return { error: "invalid_client" };
    const same = toBase64Url(new Uint8Array(proof)) === given.challenge;
    if (used.has(code) || !same || form.get("redirect_uri") !== given.redirect)
      return { error: "invalid_grant" };
    used.add(code);
    return { access_token: "a", token_type: "Bearer", id_token: await identity(given) };
  };

  const answer = async (request: Parameters<Outside>[0]): Promise<object | null> => {
    switch (request.url) {
      case `${COMPANY_ISSUER}/.well-known/openid-configuration`:
        return {
          issuer: COMPANY_ISSUER,
          authorization_endpoint: `${COMPANY_ISSUER}/authorize`,
          token_endpoint: `${COMPANY_ISSUER}/token`,
          jwks_uri: `${COMPANY_ISSUER}/keys`,
        };
      case `${COMPANY_ISSUER}/token`: {
        const form = new URLSearchParams(
          new TextDecoder().decode(request.body ?? new Uint8Array()),
        );
        const header = request.headers.find(({ name }) => name === "authorization");
        return token(form, header?.value);
      }
      // As a service that runs programs: a token that says what the test wants. An approval comes from here too.
      case `${COMPANY_ISSUER}/run`:
        return {
          token: await identity({
            claims: JSON.parse(new TextDecoder().decode(request.body ?? undefined)) as Claims,
          }),
        };
      case `${COMPANY_ISSUER}/keys`: {
        const jwk = await crypto.subtle.exportKey("jwk", (await key).publicKey);
        return { keys: [{ ...jwk, kid: "k", use: "sig" }] };
      }
      default:
        return null;
    }
  };

  return async (request) => {
    const found = await answer(request);
    const status = found === null ? 404 : "error" in found ? 400 : 200;
    return { status, headers: [], body: utf8(JSON.stringify(found ?? {})) };
  };
}
