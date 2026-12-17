/**
 * `account.<domain>`: the developer account of Forgeron Cloud (P2-17). Pages for a person in a
 * browser (passkey, devices), and the JSON calls of `stackforge login`, `whoami` and `logout`
 * under `/v1/`, which carry no cookie: the device proves itself by its key.
 */
import type { AssertionResponse, RegistrationResponse } from "./passkey.ts";
import type { AccountsObject } from "./accounts.ts";
import {
  accountPage,
  deviceCodePage,
  deviceConfirmPage,
  deviceDonePage,
  welcomePage,
} from "./account-page.ts";
import { NO_STORE, cookie, html, json, redirect, safeReturn, sameOrigin } from "./http.ts";

export const ACCOUNT = "account";
/** The browser session of the account address. */
const ACCOUNT_COOKIE = "__Host-sf_account";

export interface AccountDoor {
  accounts(): DurableObjectStub<AccountsObject>;
}

const sessionCookie = (token: string, expires: number) =>
  `${ACCOUNT_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(
    0,
    expires - Math.floor(Date.now() / 1000),
  )}`;

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** What the CLI gets: 200 with the answer, or 400 with `{ ok: false, reason }`. */
const answer = <T extends { ok: boolean }>(result: T) =>
  Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });

export async function accountService(
  request: Request,
  url: URL,
  door: AccountDoor,
): Promise<Response> {
  const accounts = door.accounts();
  const path = url.pathname;

  // The CLI's calls: JSON in, JSON out, no cookie.
  if (path.startsWith("/v1/")) {
    if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "POST only.");
    const body = await readJson(request);
    switch (path) {
      case "/v1/device/code": {
        const started = await accounts.startDevice({
          name: text(body.name),
          publicKey: text(body.publicKey),
        });
        if (!started.ok) return answer(started);
        return answer({
          ...started,
          verificationUri: `${url.origin}/device`,
          verificationUriComplete: `${url.origin}/device?code=${started.userCode}`,
        });
      }
      case "/v1/device/token":
        return answer(await accounts.pollDevice(text(body.deviceCode), text(body.signature)));
      case "/v1/identity/renew":
        return answer(await accounts.renew(text(body.device), text(body.at), text(body.signature)));
      case "/v1/device/revoke":
        return answer(
          await accounts.revokeDevice(text(body.device), text(body.at), text(body.signature)),
        );
      default:
        return json(404, "NOT_FOUND", "Nothing here.");
    }
  }

  const nonce = crypto.randomUUID().replaceAll("-", "");
  const token = cookie(request, ACCOUNT_COOKIE);
  const who = token === undefined ? null : await accounts.whoIs(token);
  const party = { origin: url.origin, rpId: url.hostname };

  if (request.method === "GET" || request.method === "HEAD") {
    if (path === "/") {
      if (who === null) return html(welcomePage(nonce, "/"), nonce);
      return html(accountPage(who, nonce), nonce);
    }
    if (path === "/device") {
      const typed = url.searchParams.get("code") ?? "";
      // Signed out: the passkey first, then back here with the code.
      if (who === null)
        return html(
          welcomePage(nonce, safeReturn(`/device?code=${encodeURIComponent(typed)}`)),
          nonce,
        );
      return html(deviceCodePage(nonce, typed), nonce);
    }
    return json(404, "NOT_FOUND", "Nothing here.");
  }

  if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "GET or POST only.");
  if (!sameOrigin(request, url)) return json(403, "FORBIDDEN", "Not from this address.");

  switch (path) {
    case "/passkey/create/options": {
      const body = await readJson(request);
      const options = await accounts.createOptions(text(body.handle), text(body.name));
      return Response.json({ ...options, rpId: party.rpId }, { headers: NO_STORE });
    }
    case "/passkey/create": {
      const body = await readJson(request);
      const made = await accounts.createAccount(body.credential as RegistrationResponse, party);
      if (!made.ok) return Response.json(made, { status: 400, headers: NO_STORE });
      return Response.json(
        { ok: true, account: made.account },
        { headers: { ...NO_STORE, "set-cookie": sessionCookie(made.token, made.expires) } },
      );
    }
    case "/passkey/sign-in/options":
      return Response.json(
        { ...(await accounts.signInOptions()), rpId: party.rpId },
        { headers: NO_STORE },
      );
    case "/passkey/sign-in": {
      const body = await readJson(request);
      const opened = await accounts.signIn(body.credential as AssertionResponse, party);
      if (!opened.ok) return Response.json(opened, { status: 401, headers: NO_STORE });
      return Response.json(
        { ok: true },
        { headers: { ...NO_STORE, "set-cookie": sessionCookie(opened.token, opened.expires) } },
      );
    }
    case "/device": {
      if (who === null || token === undefined) return redirect("/device", NO_STORE, 303);
      const form = await request.formData();
      const typed = text(form.get("code"));
      const found = await accounts.deviceRequest(token, typed);
      if (!found.ok)
        return html(
          deviceCodePage(
            nonce,
            typed,
            found.reason === "too_many"
              ? "Too many wrong codes. Run stackforge login again later."
              : "No device is waiting with this code. Check it, or run stackforge login again.",
          ),
          nonce,
        );
      return html(deviceConfirmPage(found, nonce), nonce);
    }
    case "/device/answer": {
      if (who === null || token === undefined) return redirect("/device", NO_STORE, 303);
      const form = await request.formData();
      const approve = form.get("answer") === "approve";
      const answered = await accounts.answerDevice(token, text(form.get("code")), approve);
      if (!answered.ok)
        return html(deviceCodePage(nonce, "", "This code is no longer waiting."), nonce);
      return html(deviceDonePage(approve, nonce), nonce);
    }
    case "/devices/revoke": {
      if (token !== undefined) {
        const form = await request.formData();
        await accounts.revokeFromAccount(token, text(form.get("device")));
      }
      return redirect("/", NO_STORE, 303);
    }
    case "/sign-out":
      if (token !== undefined) await accounts.signOut(token);
      return redirect(
        "/",
        {
          ...NO_STORE,
          "set-cookie": `${ACCOUNT_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
        },
        303,
      );
    default:
      return json(404, "NOT_FOUND", "Nothing here.");
  }
}
