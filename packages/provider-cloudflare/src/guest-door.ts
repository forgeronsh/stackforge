/**
 * How the guests of an app sign in, at its public address: an address, then the code sent there.
 * What it answers is the same whether the address is a guest's or not. Their session is a cookie
 * of that address alone, and opens nothing else of the Organization.
 */
import { matchRoutePath } from "@stackforge/contracts/manifest";
import { GUEST_CODE } from "@stackforge/host-core";

import { nothingOpen } from "./dispatch.ts";
import type { AppHostObject } from "./hosts.ts";
import { cookie, html, json, NO_STORE, redirect, safeReturn, sameOrigin } from "./http.ts";
import type { PlatformMail } from "./http.ts";
import { guestCodePage, guestSignInPage, type Rendered } from "./sign-in-page.tsx";

const GUEST_COOKIE = "__Host-sf_guest";
/** Where the guests sign in, at the public address of the app. */
const GUEST_PATH = "/_sf/guest";
/** What a form of the sign-in may weigh. */
const FORM_BYTES = 8192;

/**
 * In a frame of another site, the browser keeps the session apart (`Partitioned`): it opens
 * inside that site alone, and is not the one of the app's own address.
 */
const setCookie = (token: string, seconds: number, framed: boolean) =>
  `${GUEST_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=${framed ? "None; Partitioned" : "Lax"}; Max-Age=${Math.max(0, seconds)}`;

/** The session of a guest the browser gave, whether it still holds or not. */
export const guestToken = (request: Request): string | undefined => cookie(request, GUEST_COOKIE);

export interface GuestDoor {
  /** The app as its address names it. */
  app: string;
  host: DurableObjectStub<AppHostObject>;
  /** What the live version opens to its guests; empty, nobody signs in. */
  targets: readonly string[];
  /** The sites that may show the app, and so its sign-in, in a frame. */
  sites: readonly string[];
  mail(message: PlatformMail): Promise<void>;
  later(work: Promise<unknown>): void;
}

/**
 * The part of the sign-in that `request` is for: its pages and forms, or the way to them for a
 * page of the guests opened without a session. `null`: the request is not for it.
 */
export async function guestDoor(
  request: Request,
  url: URL,
  door: GuestDoor,
): Promise<Response | null> {
  const { pathname } = url;
  const { targets, host } = door;
  const read = request.method === "GET" || request.method === "HEAD";
  if (pathname !== GUEST_PATH && !pathname.startsWith(`${GUEST_PATH}/`)) {
    const page = targets.some((t) => t.startsWith("/") && matchRoutePath(t, pathname) !== null);
    if (!read || !page) return null;
    const token = guestToken(request);
    if (token !== undefined && (await host.knowsGuest(token))) return null;
    const back = new URLSearchParams({ return: `${pathname}${url.search}` });
    return redirect(`${GUEST_PATH}?${back.toString()}`, NO_STORE);
  }
  if (targets.length === 0) return nothingOpen();
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const show = (page: Rendered) => html(page, nonce, {}, "", door.sites);
  const framed = door.sites.length > 0 && request.headers.get("sec-fetch-dest") === "iframe";
  if (read) {
    if (pathname !== GUEST_PATH) return nothingOpen();
    const back = safeReturn(url.searchParams.get("return"));
    return show(guestSignInPage(door.app, back, nonce));
  }
  if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "GET or POST only.");
  // No other site signs somebody in or out.
  if (!sameOrigin(request, url)) return json(403, "FORBIDDEN", "Not from this address.");
  if (Number(request.headers.get("content-length") ?? Infinity) > FORM_BYTES)
    return json(413, "TOO_LARGE", "This form is too large.", NO_STORE);
  const form = new URLSearchParams(await request.text());
  const back = safeReturn(form.get("return"));
  const email = (form.get("email") ?? "").trim().slice(0, 254);
  switch (pathname) {
    case `${GUEST_PATH}/code`: {
      const code = await host.guestCode(email, request.headers.get("cf-connecting-ip") ?? "");
      // Sent once the answer left: how long it takes would tell who is a guest.
      if (code !== null) door.later(door.mail(codeMail(door.app, code)));
      return show(guestCodePage(email, back, nonce));
    }
    case `${GUEST_PATH}/verify`: {
      const opened = await host.signInGuest(email, form.get("code") ?? "");
      if (opened === null)
        return show(guestCodePage(email, back, nonce, "This code is wrong or too old."));
      const seconds = opened.expires - Math.floor(Date.now() / 1000);
      return redirect(
        back,
        { ...NO_STORE, "set-cookie": setCookie(opened.token, seconds, framed) },
        303,
      );
    }
    case `${GUEST_PATH}/sign-out`: {
      const token = guestToken(request);
      if (token !== undefined) await host.signOutGuest(token);
      return redirect(GUEST_PATH, { ...NO_STORE, "set-cookie": setCookie("", 0, framed) }, 303);
    }
    default:
      return nothingOpen();
  }
}

const codeMail = (app: string, { to, code }: { to: string; code: string }): PlatformMail => ({
  to,
  subject: `${code} is your sign-in code`,
  text: [
    "Hello,",
    "",
    `Your code to sign in to ${app}: ${code}`,
    "",
    `It works for ${GUEST_CODE.seconds / 60} minutes. If you did not ask for it, ignore this mail.`,
  ].join("\n"),
});
