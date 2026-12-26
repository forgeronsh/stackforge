/**
 * The sign-in address of an Organization (`<org>.<domain>`, C10): it proves who a person
 * is (a passkey, or a code by mail), keeps the Organization session in its own cookie, and hands
 * each app a one-time code for its own session (the handshake). Paths are the Rust runtime's:
 * `/`, `POST /code`, `POST /verify`, `POST /sign-out`, `/signed-out`, and the passkey calls.
 *
 * A passkey belongs to this address alone (its relying party id is the sign-in host), so an
 * app's page, which runs code the Organization did not write, can never use one.
 */
import {
  COMPANY_PATH,
  CONNECTED_PATH,
  deviceLabel,
  isPushTarget,
  PUSH_DEVICES_PATH,
  PUSH_MANIFEST_PATH,
  PUSH_PATH,
  PUSH_WORKER,
  PUSH_WORKER_PATH,
} from "@stackforge/host-core";

import { FORGERON_ICON, ORG_ICON_PATH } from "./icon.ts";
import {
  APPROVE_PATH,
  NAME,
  appOrigin,
  consoleOrigin,
  type Domains,
  type Place,
} from "./address.ts";
import type { AccountsObject } from "./accounts.ts";
import {
  NO_STORE,
  ORG_COOKIE,
  cookie,
  html,
  json,
  redirect,
  safeReturn,
  sameOrigin,
  type PlatformMail,
} from "./http.ts";
import type { AssertionResponse, RegistrationResponse } from "./passkey.ts";
import {
  SIGN_IN_CODE,
  type CompanyRefusal,
  type ForgeronRefusal,
  type Opened,
  type OrgHostObject,
} from "./org.ts";
import { addressOfApp } from "./hub.ts";
import { PUSH_OPEN, pushGonePage, pushManifest, pushPage } from "./push-page.tsx";
import {
  approvalGonePage,
  approvalPage,
  codePage,
  comesBack,
  continueUrl,
  inviteGonePage,
  invitePage,
  offerPasskeyPage,
  signedInPage,
  signedOutPage,
  signInPage,
  type Continue,
} from "./sign-in-page.tsx";

/** What the sign-in needs of the front door. */
export interface SignInDoor extends Domains {
  /** By an instance's name in storage (`Place`). */
  orgHost(storage: string): DurableObjectStub<OrgHostObject>;
  /** Sends a mail of the platform (a sign-in code) for an Organization. */
  mail(org: string, message: PlatformMail): Promise<void>;
  /** The Forgeron Cloud accounts: absent, Sign in with Forgeron is not offered. */
  accounts?(): DurableObjectStub<AccountsObject>;
}

/**
 * The cookies of a sign-in in progress elsewhere, at Forgeron or at the company, on the sign-in
 * address only: its state, the PKCE verifier, and where the person was going. Ten minutes, then
 * gone.
 */
const FLOW_COOKIE = { forgeron: "__Host-sf_forgeron", company: "__Host-sf_company" };
const FLOW_SECONDS = 10 * 60;

interface Flow {
  state: string;
  verifier: string;
  go: Continue;
  /** What the company's identity token has to carry back. */
  nonce?: string;
  /** The invitation the person came with. */
  invitation?: string;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));

const flowCookie = (where: keyof typeof FLOW_COOKIE, flow: Flow | null) =>
  flow === null
    ? `${FLOW_COOKIE[where]}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`
    : `${FLOW_COOKIE[where]}=${b64url(new TextEncoder().encode(JSON.stringify(flow)))}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${FLOW_SECONDS}`;

const challengeOf = async (verifier: string) =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

function readFlow(request: Request, where: keyof typeof FLOW_COOKIE): Flow | null {
  const raw = cookie(request, FLOW_COOKIE[where]);
  if (raw === undefined) return null;
  try {
    const written = new TextDecoder().decode(
      Uint8Array.from(atob(raw.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)),
    );
    const flow = JSON.parse(written) as Record<string, unknown>;
    const go = (flow.go ?? {}) as Record<string, unknown>;
    if (typeof flow.state !== "string" || typeof flow.verifier !== "string") return null;
    return {
      state: flow.state,
      verifier: flow.verifier,
      go: continueOf(go.app, go.return),
      nonce: text(flow.nonce),
      invitation: text(flow.invitation),
    };
  } catch {
    return null;
  }
}

/** What a person reads when Forgeron vouched for them but the Organization does not let them in. */
const FORGERON_REFUSED: Record<ForgeronRefusal | "expired", string> = {
  method_off: "This Organization does not take Forgeron accounts. Use a passkey or a code by mail.",
  not_member:
    "Your Forgeron account is not a member of this Organization. Ask an admin to invite its address.",
  linked_elsewhere:
    "This address is a member already linked to another Forgeron account. Sign in with a passkey or a code by mail.",
  person_disabled:
    "Your Forgeron account is not a member of this Organization. Ask an admin to invite its address.",
  expired: "This sign-in took too long or was already used. Try again.",
};

/** The same for an account of the company. */
const COMPANY_REFUSED: Record<CompanyRefusal | "expired" | "denied", string> = {
  method_off: "This Organization does not sign in with its company's accounts any more.",
  not_member:
    "Your company account is not a member of this Organization. Ask an admin to invite its address.",
  linked_elsewhere:
    "The member with your address signs in with another account of your company. Ask an admin.",
  person_disabled:
    "Your company account is not a member of this Organization. Ask an admin to invite its address.",
  unreachable: "Your company's sign-in does not answer. Try again in a moment.",
  refused:
    "Your company's sign-in refused this Organization. Its admin has to check the client id and secret.",
  identity: "What your company's sign-in answered cannot be trusted. Tell an admin.",
  expired: "This sign-in took too long or was already used. Try again.",
  denied: "Your company's sign-in did not let you through.",
};

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** The browser that was added for the pushes, to follow who signs in on it. */
const DEVICE_COOKIE = "__Host-sf_device";
const DEVICE_SECONDS = 400 * 86_400;

const orgCookie = (token: string, expires: number) =>
  `${ORG_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(
    0,
    expires - Math.floor(Date.now() / 1000),
  )}`;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function continueOf(app: unknown, back: unknown): Continue {
  const slug = typeof app === "string" && NAME.test(app) ? app : null;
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
  { organization, address: org, storage }: Place,
): Promise<Response> {
  const host = door.orgHost(storage);
  const nonce = crypto.randomUUID().replaceAll("-", "");
  // Its forms go on to the app a person signs in for, or to the console: other addresses.
  const page = async (rendered: Parameters<typeof html>[0], n: string, headers: HeadersInit = {}) =>
    html(
      // The tab shows the Organization's icon (the anvil answers there when it set none).
      {
        ...rendered,
        html: rendered.html.replace(`href="${FORGERON_ICON}"`, `href="${ORG_ICON_PATH}"`),
      },
      n,
      headers,
      [
        `https://*.${door.domain}`,
        ...(door.consoleDomain === undefined ? [] : [consoleOrigin(door)]),
        // An Org Host of the version before, while a deploy spreads, has no such question.
        ...(await host.mainDomains().catch(() => [])).map((domain) => `https://${domain}`),
      ].join(" "),
    );
  const party = { origin: url.origin, rpId: url.hostname };
  const token = cookie(request, ORG_COOKIE);
  const path = url.pathname;

  /** The session just opened, and the browser with it, when it shows somebody's pushes. */
  const sessionCookie = async (opened: Opened) => {
    const device = cookie(request, DEVICE_COOKIE);
    if (device !== undefined) await host.deviceSignedIn(device, opened.token);
    return orgCookie(opened.token, opened.expires);
  };

  // Sign in with Forgeron is offered where the platform has accounts and the admin left it on.
  const ways = async () => {
    const { forgeron, company } = await host.signInMethods();
    return { forgeron: forgeron && door.accounts !== undefined, company };
  };

  /** The person comes back signed in: on to where they were going. */
  const signedIn = async (from: keyof typeof FLOW_COOKIE, opened: Opened, go: Continue) => {
    const headers = new Headers(NO_STORE);
    headers.append("set-cookie", flowCookie(from, null));
    headers.append("set-cookie", await sessionCookie(opened));
    headers.set("location", continueUrl(go));
    return new Response(null, { status: 302, headers });
  };

  if (request.method === "GET" || request.method === "HEAD") {
    if (path === "/signed-out") return page(signedOutPage(nonce), nonce);
    if (path === "/forgeron/start") {
      // OAuth 2.0 with PKCE (RFC 7636): the verifier stays in this address's cookie, only its
      // S256 goes to the console, and the code comes back here alone.
      const go = continueOf(url.searchParams.get("app"), url.searchParams.get("return"));
      if (!(await ways()).forgeron) return redirect(continueUrl(go), NO_STORE);
      const flow: Flow = { state: random(16), verifier: random(32), go };
      const challenge = await challengeOf(flow.verifier);
      const authorize = new URL(`${consoleOrigin(door)}/authorize`);
      authorize.searchParams.set("org", org);
      authorize.searchParams.set("state", flow.state);
      authorize.searchParams.set("challenge", challenge);
      return redirect(authorize.toString(), {
        ...NO_STORE,
        "set-cookie": flowCookie("forgeron", flow),
      });
    }
    if (path === "/forgeron/callback") {
      const flow = readFlow(request, "forgeron");
      const go = flow?.go ?? continueOf(null, null);
      const offered = await ways();
      const refused = (reason: ForgeronRefusal | "expired") => {
        const refusal = signInPage(org, go, nonce, FORGERON_REFUSED[reason], {
          ...offered,
          forgeron: offered.forgeron && reason !== "method_off",
        });
        return page(refusal, nonce, { "set-cookie": flowCookie("forgeron", null) });
      };
      const accounts = door.accounts?.();
      if (accounts === undefined || !offered.forgeron) return refused("method_off");
      if (flow === null || url.searchParams.get("state") !== flow.state) return refused("expired");
      const person = await accounts.redeemOrgCode(
        url.searchParams.get("code") ?? "",
        org,
        flow.verifier,
      );
      if (person === null) return refused("expired");
      const opened = await host.signInWithForgeron(person);
      if (!opened.ok) return refused(opened.reason);
      return signedIn("forgeron", opened, go);
    }
    if (path === "/company/start") {
      const go = continueOf(url.searchParams.get("app"), url.searchParams.get("return"));
      const flow = {
        state: random(16),
        verifier: random(32),
        nonce: random(16),
        go,
        invitation: (url.searchParams.get("invitation") ?? "").slice(0, 200),
      };
      const address = await host.companyStart({
        redirect: `${url.origin}${COMPANY_PATH}`,
        state: flow.state,
        nonce: flow.nonce,
        challenge: await challengeOf(flow.verifier),
      });
      if (address === null) return redirect(continueUrl(go), NO_STORE);
      return redirect(address, { ...NO_STORE, "set-cookie": flowCookie("company", flow) });
    }
    if (path === COMPANY_PATH) {
      const flow = readFlow(request, "company");
      const go = flow?.go ?? continueOf(null, null);
      const refused = async (reason: keyof typeof COMPANY_REFUSED) => {
        const refusal = signInPage(org, go, nonce, COMPANY_REFUSED[reason], await ways());
        return page(refusal, nonce, { "set-cookie": flowCookie("company", null) });
      };
      if (flow === null || url.searchParams.get("state") !== flow.state) return refused("expired");
      const code = url.searchParams.get("code");
      if (code === null) return refused("denied");
      const redirectedTo = `${url.origin}${COMPANY_PATH}`;
      const opened = await host.signInWithCompany(
        { code, verifier: flow.verifier, nonce: flow.nonce ?? "", redirect: redirectedTo },
        flow.invitation || null,
      );
      return opened.ok ? signedIn("company", opened, go) : refused(opened.reason);
    }
    if (path === CONNECTED_PATH) {
      const done = await host.finishConnecting(url.search, token);
      if (done.ok && done.back !== null) return redirect(done.back, NO_STORE);
      return new Response(
        done.ok ? "The account is connected. You can close this page.\n" : `${done.why}\n`,
        {
          status: done.ok ? 200 : 400,
          headers: {
            ...NO_STORE,
            "content-type": "text/plain; charset=utf-8",
            "x-content-type-options": "nosniff",
          },
        },
      );
    }
    if (path === "/invite") {
      const invited = url.searchParams.get("token") ?? "";
      const found = invited === "" ? null : await host.invitation(invited);
      if (found === null) return page(inviteGonePage(nonce), nonce);
      const name = (url.searchParams.get("name") ?? "").slice(0, 100);
      const invitation = { email: found.email, token: invited };
      return page(invitePage(org, invitation, nonce, name, (await ways()).company), nonce);
    }
    if (path === APPROVE_PATH) {
      const asked = ["app", "run", "step"].map((name) => url.searchParams.get(name) ?? "");
      const [app = "", run = "", step = ""] = asked;
      const here: Continue = { app: null, return: `${APPROVE_PATH}${url.search}` };
      const signed = token === undefined ? null : await host.whoIs(token, party.rpId);
      if (token === undefined || signed === null)
        return page(signInPage(org, here, nonce, undefined, await ways()), nonce);
      const approval = await host.approvalOf(token, app, run, step);
      if (approval === null) return page(approvalGonePage(nonce), nonce);
      if (signed.passkeys === 0) return page(offerPasskeyPage(signed.name, here, nonce), nonce);
      return page(approvalPage(approval, nonce), nonce);
    }
    if (path === PUSH_WORKER_PATH)
      return new Response(PUSH_WORKER, {
        headers: {
          "cache-control": "no-cache",
          "content-type": "text/javascript; charset=utf-8",
          "x-content-type-options": "nosniff",
        },
      });
    if (path === PUSH_MANIFEST_PATH)
      return Response.json(pushManifest(org), {
        headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" },
      });
    const opens = PUSH_OPEN.exec(path)?.[1];
    if (path === PUSH_PATH || opens !== undefined) {
      const here: Continue = { app: null, return: `${path}${url.search}` };
      if (token === undefined || (await host.whoIs(token, party.rpId)) === null)
        return page(signInPage(org, here, nonce, undefined, await ways()), nonce);
      if (opens !== undefined) {
        const found = await host.openPush(token, Number(opens));
        if (found === null) return page(pushGonePage(nonce), nonce);
        const { app, link } = found;
        // An app gives a path of its own; only the host names another address.
        const at = link?.startsWith("https://")
          ? link
          : `${addressOfApp(app, org, door.domain)}${(link ?? "/").slice(1)}`;
        return redirect(at, NO_STORE);
      }
      const from = continueOf(url.searchParams.get("app"), url.searchParams.get("return"));
      const app = from.app === null ? null : await host.appAt(from.app);
      const back = app && {
        url: `${addressOfApp(app, org, door.domain)}${(from.return.split("#")[0] ?? "/").slice(1)}`,
        name: app.slug,
      };
      const answer = await page(pushPage(org, await host.pushPublicKey(), back, nonce), nonce);
      const policy = answer.headers.get("content-security-policy") ?? "";
      answer.headers.set(
        "content-security-policy",
        `${policy}; worker-src 'self'; manifest-src 'self'`,
      );
      return answer;
    }
    if (path !== "/") return json(404, "NOT_FOUND", "Nothing here.");
    const go = continueOf(url.searchParams.get("app"), url.searchParams.get("return"));
    const who = token === undefined ? null : await host.whoIs(token, party.rpId);
    if (who === null) return page(signInPage(org, go, nonce, undefined, await ways()), nonce);
    if (go.app === null && comesBack(go)) return redirect(go.return, NO_STORE);
    if (go.app === null) {
      // Signed in, nowhere asked for: the Organization's hub, where it has one.
      if ((await host.appAt("hub")) !== null)
        return redirect(`${appOrigin("hub", org, door.domain)}/`, NO_STORE);
      return page(signedInPage(who, nonce, `${consoleOrigin(door)}/orgs/${organization}`), nonce);
    }
    // The handshake's first half: the Organization session gives a code for one app.
    const installed = await host.appAt(go.app);
    if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");
    const handed = await host.handoff(token ?? "", installed.app);
    if (!handed.ok) return page(signInPage(org, go, nonce, undefined, await ways()), nonce);
    // An app on the Organization's address trades its code here, under its path.
    const under = installed.paths.includes("/") ? "" : installed.paths[0];
    const { domain = null } = installed;
    const own = domain === null ? appOrigin(go.app, org, door.domain) : `https://${domain}`;
    const at = under === undefined ? own : `${url.origin}${under}`;
    const back = new URL(`${at}/_sf/session`);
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
        return page(
          signInPage(org, go, nonce, "Type the address you use at work.", await ways()),
          nonce,
        );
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
      return page(codePage(email, go, nonce), nonce);
    }
    case "/verify": {
      const form = await request.formData();
      const go = continueOf(form.get("app"), form.get("return"));
      const email = text(form.get("email"));
      const opened = await host.signInWithCode(email, text(form.get("code")));
      if (!opened.ok)
        return page(codePage(email, go, nonce, "This code is wrong or too old."), nonce);
      const set = { "set-cookie": await sessionCookie(opened) };
      const who = await host.whoIs(opened.token, party.rpId);
      // Signed in by mail without a passkey: one is offered before going on.
      if (who !== null && who.passkeys === 0)
        return page(offerPasskeyPage(who.name, go, nonce), nonce, set);
      return redirect(continueUrl(go), { ...NO_STORE, ...set }, 303);
    }
    case "/invite": {
      // Holding the token proves the mailbox: it was only ever sent to the invited address.
      const form = await request.formData();
      const invited = text(form.get("token"));
      const found = await host.invitation(invited);
      const name = text(form.get("name")).trim().slice(0, 100);
      if (found === null) return page(inviteGonePage(nonce), nonce);
      if (name === "")
        return page(
          invitePage(
            org,
            { email: found.email, token: invited },
            nonce,
            "",
            (await ways()).company,
          ),
          nonce,
        );
      const opened = await host.acceptInvitation(invited, found.email, name);
      if (!opened.ok) return page(inviteGonePage(nonce), nonce);
      const set = { "set-cookie": await sessionCookie(opened) };
      return page(offerPasskeyPage(name, { app: null, return: "/" }, nonce), nonce, set);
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
        { headers: { ...NO_STORE, "set-cookie": await sessionCookie(opened) } },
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
    case `${APPROVE_PATH}/options`: {
      const body = await readJson(request);
      const [app, run, step] = [text(body.app), text(body.run), text(body.step)];
      const answer = { app, run, step, approved: body.approved === true };
      const options = token === undefined ? null : await host.approvalOptions(token, answer, party);
      if (options === null)
        return json(403, "FORBIDDEN", "This approval does not wait for you.", NO_STORE);
      return Response.json({ ...options, rpId: party.rpId }, { headers: NO_STORE });
    }
    case `${APPROVE_PATH}/sign`: {
      if (token === undefined) return json(401, "UNAUTHENTICATED", "Sign in first.", NO_STORE);
      const { credential } = await readJson(request);
      const signed = await host.signApproval(token, credential as AssertionResponse, party);
      return Response.json(signed, { status: signed.ok ? 200 : 403, headers: NO_STORE });
    }
    case PUSH_DEVICES_PATH: {
      const { endpoint, p256dh, auth } = await readJson(request);
      const target = { endpoint: text(endpoint), p256dh: text(p256dh), auth: text(auth) };
      if (!(await isPushTarget(target)))
        return json(400, "BAD_REQUEST", "This browser gave no address to send to.", NO_STORE);
      const label = deviceLabel(request.headers.get("user-agent") ?? "");
      const id = token === undefined ? null : await host.addDevice(token, label, target);
      if (id === null) return json(401, "UNAUTHENTICATED", "Sign in first.", NO_STORE);
      return Response.json(
        { ok: true, id },
        {
          headers: {
            ...NO_STORE,
            "set-cookie": `${DEVICE_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_SECONDS}`,
          },
        },
      );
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
