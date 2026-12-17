/**
 * The sign-in address of an Organization (`sign-in.<org>.<domain>`, C10): it proves who a person
 * is (a passkey, or a code by mail), keeps the Organization session in its own cookie, and hands
 * each app a one-time code for its own session (the handshake). Paths are the Rust runtime's:
 * `/`, `POST /code`, `POST /verify`, `POST /sign-out`, `/signed-out`, and the passkey calls.
 *
 * A passkey belongs to this address alone (its relying party id is the sign-in host), so an
 * app's page, which runs code the Organization did not write, can never use one.
 */
import {
  LABEL,
  ORG_COOKIE,
  cookie,
  json,
  redirect,
  safeReturn,
  sameOrigin,
  type PlatformMail,
} from "./http.ts";
import type { AssertionResponse, RegistrationResponse } from "./passkey.ts";
import { SIGN_IN_CODE, type OrgHostObject } from "./org.ts";
import {
  codePage,
  continueUrl,
  inviteGonePage,
  invitePage,
  offerPasskeyPage,
  signedInPage,
  signedOutPage,
  signInPage,
  type Continue,
  type Rendered,
} from "./sign-in-page.ts";

/** What the sign-in needs of the front door. */
export interface SignInDoor {
  /** The domain under which every Organization has its addresses (`forgeron.example`). */
  domain: string;
  orgHost(org: string): DurableObjectStub<OrgHostObject>;
  /** Sends a mail of the platform (a sign-in code) for an Organization. */
  mail(org: string, message: PlatformMail): Promise<void>;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

const NO_STORE = { "cache-control": "no-store" };

function html({ status, html: body }: Rendered, nonce: string, headers: HeadersInit = {}) {
  return new Response(body, {
    status,
    headers: {
      ...NO_STORE,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join("; "),
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
}

const orgCookie = (token: string, expires: number) =>
  `${ORG_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(
    0,
    expires - Math.floor(Date.now() / 1000),
  )}`;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function continueOf(app: unknown, back: unknown): Continue {
  const slug = typeof app === "string" && LABEL.test(app) ? app : null;
  return { app: slug, return: safeReturn(typeof back === "string" ? back : null) };
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function signIn(
  request: Request,
  url: URL,
  door: SignInDoor,
  org: string,
): Promise<Response> {
  const host = door.orgHost(org);
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const party = { origin: url.origin, rpId: url.hostname };
  const token = cookie(request, ORG_COOKIE);
  const path = url.pathname;

  if (request.method === "GET" || request.method === "HEAD") {
    if (path === "/signed-out") return html(signedOutPage(nonce), nonce);
    if (path === "/invite") {
      const invited = url.searchParams.get("token") ?? "";
      const found = invited === "" ? null : await host.invitation(invited);
      if (found === null) return html(inviteGonePage(nonce), nonce);
      return html(invitePage(org, { email: found.email, token: invited }, nonce), nonce);
    }
    if (path !== "/") return json(404, "NOT_FOUND", "Nothing here.");
    const go = continueOf(url.searchParams.get("app"), url.searchParams.get("return"));
    const who = token === undefined ? null : await host.whoIs(token);
    if (who === null) return html(signInPage(org, go, nonce), nonce);
    if (go.app === null) return html(signedInPage(who, nonce), nonce);
    // The handshake's first half: the Organization session gives a code for one app.
    const installed = await host.appAt(go.app);
    if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");
    const handed = await host.handoff(token ?? "", installed.app);
    if (!handed.ok) return html(signInPage(org, go, nonce), nonce);
    const back = new URL(`https://${go.app}.${org}.${door.domain}/_sf/session`);
    back.searchParams.set("code", handed.code);
    back.searchParams.set("return", go.return);
    return redirect(back.toString(), NO_STORE);
  }

  if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "GET or POST only.");
  // Every POST comes from a page of this address: no other site can sign a person in or out.
  if (!sameOrigin(request, url)) return json(403, "FORBIDDEN", "Not from this address.");

  switch (path) {
    case "/code": {
      const form = await request.formData();
      const go = continueOf(form.get("app"), form.get("return"));
      const email = text(form.get("email")).trim().toLowerCase();
      if (!EMAIL.test(email))
        return html(signInPage(org, go, nonce, "Type the address you use at work."), nonce);
      const code = await host.requestCode(email);
      if (code !== null)
        await door.mail(org, {
          to: code.to,
          subject: `${code.code} is your sign-in code`,
          text: [
            code.name === "" ? "Hello," : `Hello ${code.name},`,
            "",
            `Your code to sign in to ${org}: ${code.code}`,
            "",
            `It works for ${SIGN_IN_CODE.seconds / 60} minutes. If you did not ask for it, ignore this mail.`,
          ].join("\n"),
        });
      return html(codePage(email, go, nonce), nonce);
    }
    case "/verify": {
      const form = await request.formData();
      const go = continueOf(form.get("app"), form.get("return"));
      const email = text(form.get("email"));
      const opened = await host.signInWithCode(email, text(form.get("code")));
      if (!opened.ok)
        return html(codePage(email, go, nonce, "This code is wrong or too old."), nonce);
      const set = { "set-cookie": orgCookie(opened.token, opened.expires) };
      const who = await host.whoIs(opened.token);
      // Signed in by mail without a passkey: one is offered before going on.
      if (who !== null && who.passkeys === 0)
        return html(offerPasskeyPage(who.name, go, nonce), nonce, set);
      return redirect(continueUrl(go), { ...NO_STORE, ...set }, 303);
    }
    case "/invite": {
      // Holding the token proves the mailbox: it was only ever sent to the invited address.
      const form = await request.formData();
      const invited = text(form.get("token"));
      const found = await host.invitation(invited);
      const name = text(form.get("name")).trim().slice(0, 100);
      if (found === null) return html(inviteGonePage(nonce), nonce);
      if (name === "")
        return html(invitePage(org, { email: found.email, token: invited }, nonce), nonce);
      const opened = await host.acceptInvitation(invited, found.email, name);
      if (!opened.ok) return html(inviteGonePage(nonce), nonce);
      const set = { "set-cookie": orgCookie(opened.token, opened.expires) };
      return html(offerPasskeyPage(name, { app: null, return: "/" }, nonce), nonce, set);
    }
    case "/passkey/sign-in/options":
      return Response.json(
        { ...(await host.signInOptions()), rpId: party.rpId },
        { headers: NO_STORE },
      );
    case "/passkey/sign-in": {
      const body = await readJson(request);
      const go = continueOf(body.app, body.return);
      const opened = await host.signInWithPasskey(body.credential as AssertionResponse, party);
      if (!opened.ok) return Response.json(opened, { status: 401, headers: NO_STORE });
      return Response.json(
        { ok: true, next: continueUrl(go) },
        { headers: { ...NO_STORE, "set-cookie": orgCookie(opened.token, opened.expires) } },
      );
    }
    case "/passkey/register/options": {
      const options = token === undefined ? null : await host.registerOptions(token);
      if (options === null) return json(401, "UNAUTHENTICATED", "Sign in first.", NO_STORE);
      return Response.json({ ...options, rpId: party.rpId, rpName: org }, { headers: NO_STORE });
    }
    case "/passkey/register": {
      if (token === undefined) return json(401, "UNAUTHENTICATED", "Sign in first.", NO_STORE);
      const body = await readJson(request);
      const added = await host.registerPasskey(
        token,
        body.credential as RegistrationResponse,
        party,
      );
      return Response.json(added, { status: added.ok ? 200 : 400, headers: NO_STORE });
    }
    case "/sign-out":
      if (token !== undefined) await host.endSession({ token });
      return redirect(
        "/signed-out",
        {
          ...NO_STORE,
          "set-cookie": `${ORG_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
        },
        303,
      );
    default:
      return json(404, "NOT_FOUND", "Nothing here.");
  }
}
