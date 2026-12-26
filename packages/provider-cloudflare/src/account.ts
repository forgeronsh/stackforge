/**
 * `console.<domain>`: the developer account of Forgeron Cloud (P2-17) and its console. A person
 * does everything in the browser: creates an account (username, full name, mail address proven
 * by a code, a passkey), creates an Organization and joins it as its admin, sees its apps and
 * invites and manages its members. The JSON calls of `stackforge login`, `whoami`, `logout` and
 * `org` live under `/v1/` and carry no cookie: the device proves itself by its key.
 */
import { ADMIN_TEAM } from "@stackforge/host-core";

import { CONSOLE, NAME, appOrigin, orgOrigin } from "./address.ts";
import type { AssertionResponse, RegistrationResponse } from "./passkey.ts";
import type { AccountView, AccountsObject } from "./accounts.ts";
import { EMAIL_CODE } from "./accounts.ts";
import type { ControlObject, CreateRefusal } from "./control.ts";
import { DEFAULT_REGION, parseRegion, type Region } from "./region.tsx";
import { ICON_REFUSED, decodeIcon, iconResponse, readIcon, type StoredIcon } from "./icon.ts";
import type { DeployEvent } from "@stackforge/contracts/deploy";
import {
  deployApi,
  endCountersign,
  serviceBlob,
  signedCall,
  type DeployDoor,
} from "./deploy-api.ts";
import { sealBundleCall, submissionsApi } from "./submissions-api.ts";
import type { Visibility } from "./developer.ts";
import { installPage, profilePage } from "./console-public.tsx";
import { backupCall, operatorApi } from "./operator.ts";
import type { OrgHostObject } from "./org.ts";
import {
  authorizePage,
  deviceCodePage,
  agreedPage,
  agreementPage,
  deviceConfirmPage,
  deviceDonePage,
  newOrganizationPage,
  signUpPage,
  verifyEmailPage,
  welcomePage,
} from "./account-page.tsx";
import {
  accountSectionPage,
  developerPage,
  buildPage,
  buildsPage,
  organizationPage,
  overviewPage,
  unknownOrganizationPage,
  type BuildSummary,
  type ConsoleAccount,
  type ConsoleOrganization,
  type DeveloperPage,
  type OrganizationSection,
  type OrganizationView,
} from "./console-page.tsx";
import { SETUP_STEPS, STARTERS, setupPage, type SetupStep, type SetupView } from "./setup-page.tsx";
import {
  NO_STORE,
  cookie,
  html,
  json,
  redirect,
  safeReturn,
  sameOrigin,
  type PlatformMail,
} from "./http.ts";

/** The browser session of the account address. */
const ACCOUNT_COOKIE = "__Host-sf_account";

export interface AccountDoor {
  /** The domain Organizations live under, which may be another than the console's. */
  domain: string;
  accounts(): DurableObjectStub<AccountsObject>;
  /** The control plane, where Organizations are created: absent, `/v1/organizations/*` is 404. */
  control?(): DurableObjectStub<ControlObject>;
  /** An Organization's host, for the console's pages of the Organizations an account owns. */
  orgHost?(org: string): DurableObjectStub<OrgHostObject>;
  /** Sends a mail of the platform for an Organization (its first admin's invitation). */
  mail?(org: string, message: PlatformMail): Promise<void>;
  /** The deploys (C7): absent, `/v1/orgs/*`, `/v1/blobs/*` and `/v1/deploys/*` are 404. */
  deploys?: DeployDoor;
  /** The operator's token (`SF_OPERATOR_TOKEN`): absent, `/v1/operator/*` is 404. */
  operatorToken?: string;
}

/** Sealing a bundle built elsewhere; the older name is what the first CLIs call. */
const SEAL_PATHS = ["/v1/seal", "/v1/countersign"];
const DEPLOY_PATHS = ["/v1/orgs/", "/v1/blobs/", "/v1/deploys/"];

/** The headers of a CLI call signed by its device (see `deviceMessage.call`). */
export const SIGNED_CALL = {
  device: "x-stackforge-device",
  at: "x-stackforge-at",
  signature: "x-stackforge-signature",
};

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

/** The Organizations of the signed-in developer: create, list, back up, restore, delete. */
async function organizationsApi(
  request: Request,
  url: URL,
  door: AccountDoor,
  control: DurableObjectStub<ControlObject>,
): Promise<Response> {
  const raw = await request.text();
  const signed = await door.accounts().authorizeCall({
    device: request.headers.get(SIGNED_CALL.device) ?? "",
    at: request.headers.get(SIGNED_CALL.at) ?? "",
    signature: request.headers.get(SIGNED_CALL.signature) ?? "",
    method: request.method,
    path: url.pathname,
    bodySha256: hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))),
  });
  if (!signed.ok) return Response.json(signed, { status: 401, headers: NO_STORE });
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    if (typeof parsed === "object" && parsed !== null) body = parsed as Record<string, unknown>;
  } catch {
    return json(400, "BAD_REQUEST", "The body is not JSON.");
  }
  switch (url.pathname) {
    case "/v1/organizations/create": {
      // The icon comes as base64 in `icon`; the same checks as the form's.
      let icon: StoredIcon | undefined;
      if (body.icon !== undefined) {
        const typed = typeof body.icon === "string" ? decodeIcon(body.icon) : "not_an_image";
        if (typeof typed === "string") return answer({ ok: false, reason: "invalid_icon" });
        icon = typed;
      }
      const created = await control.create({
        handle: text(body.handle),
        name: text(body.name),
        owner: signed.account,
        adminEmail: text(body.adminEmail),
        ...(parseRegion(body.region) === null
          ? {}
          : { region: parseRegion(body.region) as Region }),
        ...(icon === undefined ? {} : { icon }),
      });
      if (!created.ok) return answer(created);
      const { handle } = created.organization;
      const { domain } = door;
      const link = `${orgOrigin(handle, domain)}/invite?token=${created.invitation.token}`;
      await door.mail?.(handle, {
        to: created.invitation.email,
        subject: `You are invited to ${created.organization.name}`,
        text: `@${signed.handle} created ${created.organization.name} on Forgeron Cloud and invited you as its admin.\n\nJoin within 7 days: ${link}\n`,
      });
      return answer({
        ok: true,
        organization: created.organization,
        hub: `${appOrigin("hub", handle, domain)}/`,
        invited: created.invitation.email,
      });
    }
    case "/v1/organizations/list":
      return answer({ ok: true, organizations: await control.organizations(signed.account) });
    case "/v1/organizations/delete": {
      const organization = { handle: text(body.handle), owner: signed.account };
      const removed = await control.remove(organization.handle, signed.account);
      if (removed.ok)
        for (const countersign of await door.accounts().dissolve(organization))
          await endCountersign(control, countersign);
      if (removed.ok) return answer({ ok: true });
      return answer({ ok: false, reason: removed.held === true ? "held" : "unknown_organization" });
    }
    case "/v1/organizations/backups":
    case "/v1/organizations/backup":
    case "/v1/organizations/restore": {
      // The address of an instance: the Organization's handle for its main one.
      const handle = text(body.handle);
      const place = await control.place(handle);
      const owned = await control.organizations(signed.account);
      if (
        door.orgHost === undefined ||
        place === null ||
        !owned.some((o) => o.handle === place.organization)
      )
        return answer({ ok: false, reason: "unknown_organization" });
      const [action] = url.pathname.split("/").slice(-1);
      return answer(
        await backupCall(door.orgHost(place.storage), handle, action ?? "", body, signed.handle),
      );
    }
    default:
      return json(404, "NOT_FOUND", "Nothing here.");
  }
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

/** The setup's own address: `/orgs/<handle>/setup`, the step in `?step=`. */
const SETUP_PATH = /^\/orgs\/([a-z][a-z0-9]{0,38})\/setup$/;
const stepOf = (value: string | null): SetupStep =>
  (SETUP_STEPS as readonly string[]).includes(value ?? "") ? (value as SetupStep) : "icon";
/** Addresses typed in the setup's People step: commas, semicolons, spaces or new lines. */
const ADDRESSES = /[\s,;]+/;
const MAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** What the CLI gets: 200 with the answer, or 400 with `{ ok: false, reason }`. */
const answer = <T extends { ok: boolean }>(result: T) =>
  Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });

/** Where Sign in with Forgeron goes back to: the Organization's own sign-in address only. */
const callbackOf = (org: string, domain: string, code: string, state: string) =>
  `${orgOrigin(org, domain)}/forgeron/callback?${new URLSearchParams({ code, state }).toString()}`;

/** Where an Organization's sign-in starts Sign in with Forgeron. */
const forgeronStartOf = (org: string, domain: string) => `${orgOrigin(org, domain)}/forgeron/start`;

const STATE = /^[A-Za-z0-9_-]{16,64}$/;
/** An Organization's page: its handle, then the section (console-page.ts ORGANIZATION_SECTIONS). */
const ORGANIZATION_PATH =
  /^\/orgs\/([a-z][a-z0-9]{0,38})((?:\/usage|\/apps|\/updates|\/logs|\/audit|\/support|\/settings(?:\/members|\/mcp)?|\/hosting(?:\/apps|\/domains|\/backups)?)?)$/;
/** The technical detail of one app of an Organization, under its Hosting page. */
const HOSTING_APP_PATH = /^\/orgs\/([a-z][a-z0-9]{0,38})\/hosting\/apps\/([a-z][a-z0-9]{0,38})$/;
/** The three Settings pages that became tabs of Hosting: where each one went. */
const MOVED_TO_HOSTING: Record<string, string> = {
  hosting: "",
  domains: "/domains",
  data: "/backups",
};
const MOVED_PATH = /^\/orgs\/([a-z][a-z0-9]{0,38})\/settings\/(hosting|domains|data)$/;
/** The section a refused form of an Organization shows its error in. */
const sectionOf = (action: string | undefined): OrganizationSection =>
  action === "join"
    ? ""
    : action === "methods/forgeron" || action === "default-app" || action?.startsWith("icon")
      ? "/settings"
      : action?.startsWith("mcp/")
        ? "/settings/mcp"
        : "/settings/members";
/** The Builds of an Organization, and one build of it. */
const BUILDS_PATH = /^\/orgs\/([a-z][a-z0-9]{0,38})\/builds(?:\/(dep_[0-9A-HJKMNP-TV-Z]{26}))?$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export async function accountService(
  request: Request,
  url: URL,
  door: AccountDoor,
): Promise<Response> {
  const accounts = door.accounts();
  const path = url.pathname;

  // The CLI's calls: JSON in, JSON out, no cookie.
  if (path.startsWith("/v1/")) {
    const control = door.control?.();
    if (path === "/v1/revocations" && request.method === "GET" && control !== undefined) {
      // Forgeron's signed revocation list, for any server that trusts its root.
      const list = await control.revocations();
      return list === null
        ? json(404, "NOT_FOUND", "Forgeron has revoked nothing yet.")
        : Response.json(list, { headers: { "cache-control": "public, max-age=300" } });
    }
    // What every server of Forgeron Cloud trusts: public keys, for `stackforge verify`.
    if (path === "/v1/trust-root" && request.method === "GET" && control !== undefined)
      return Response.json(await control.trustRoot(), { headers: NO_STORE });
    const bearer = request.headers.get("authorization") ?? "";
    if (bearer.startsWith("Bearer sfk_") && control !== undefined) {
      // A CI job's service key: it uploads a bundle and has it sealed, nothing else.
      const who = await control.authorizeServiceKey(bearer.slice("Bearer ".length));
      if (who === null)
        return json(401, "SF0015", "This service key is unknown, revoked or expired.");
      if (request.method === "PUT" && path.startsWith("/v1/blobs/") && door.deploys)
        return serviceBlob(request, path, door.deploys);
      if (SEAL_PATHS.includes(path)) {
        let parsed: unknown;
        try {
          parsed = await request.json();
        } catch {
          parsed = undefined;
        }
        const others = await accounts.publishesFor(who.account);
        return sealBundleCall(request, () => parsed, { ...who, others }, control, "service-key");
      }
      return json(403, "SF6035", "A service key only uploads a bundle and has it sealed.");
    }
    if (DEPLOY_PATHS.some((p) => path.startsWith(p)) && door.deploys && control !== undefined)
      return deployApi(
        request,
        url,
        accounts,
        control,
        { ...door.deploys, ...(door.mail === undefined ? {} : { mail: door.mail }) },
        door.domain,
      );
    if (
      (path === "/v1/developer" ||
        path === "/v1/submissions" ||
        path.startsWith("/v1/submissions/") ||
        path === "/v1/marketplace" ||
        path === "/v1/partner" ||
        path === "/v1/clearances" ||
        SEAL_PATHS.includes(path) ||
        path === "/v1/service-keys" ||
        path.startsWith("/v1/service-keys/") ||
        path === "/v1/apps" ||
        path.startsWith("/v1/apps/")) &&
      control !== undefined
    ) {
      // The Developer Program's calls (submissions-api.ts), signed by the device.
      const call = await signedCall(request, url, accounts);
      if (call instanceof Response) return call;
      const body = () => {
        try {
          return JSON.parse(new TextDecoder().decode(call.raw) || "{}") as unknown;
        } catch {
          return undefined;
        }
      };
      return submissionsApi(request, path.split("/").slice(2), call.signed, control, body, {
        accounts,
        raw: call.raw,
        proof: call.proof,
        publicKey: (await accounts.devicePublicKey(call.proof.device)) ?? "",
      });
    }
    if (path.startsWith("/v1/operator/") && control !== undefined)
      return operatorApi(request, url, control, door.operatorToken, {
        accounts,
        domain: door.domain,
        ...(door.orgHost === undefined ? {} : { orgHost: door.orgHost }),
        ...(door.mail === undefined ? {} : { mail: door.mail }),
      });
    if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "POST only.");
    if (path.startsWith("/v1/organizations/") && control !== undefined)
      return organizationsApi(request, url, door, control);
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
  const { domain } = door;
  const control = door.control?.();
  // Its forms go on to an Organization's address: a new one's invitation, "Join as admin".
  const page = (rendered: Parameters<typeof html>[0], n: string) =>
    html(rendered, n, {}, `https://*.${domain}`);
  const owned = async (account: string): Promise<ConsoleOrganization[]> =>
    control === undefined
      ? []
      : (await control.organizations(account)).map(
          ({ handle, name, icon, setupHidden, region, created }) => ({
            handle,
            name,
            icon,
            setupHidden,
            region,
            created,
          }),
        );

  if (request.method === "GET" || request.method === "HEAD") {
    // Anyone opens a developer's profile and an app's install page.
    const profileOf = /^\/@([a-z][a-z0-9-]{0,38})$/.exec(path)?.[1];
    if (profileOf !== undefined && control !== undefined)
      return page(profilePage(await control.publicProfile(profileOf), profileOf, nonce), nonce);
    const installOf = /^\/m\/([a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62})$/.exec(path)?.[1];
    if (installOf !== undefined && control !== undefined) {
      const share = url.searchParams.get("share");
      const shown = await control.publicApp(installOf, share);
      const viewer =
        who === null || !who.emailVerified
          ? ({ kind: "anonymous" } as const)
          : ({
              kind: "member",
              organizations: (await owned(who.id)).map((o) => ({ handle: o.handle, name: o.name })),
            } as const);
      return page(installPage(shown, viewer, share, nonce), nonce);
    }
    const chooseOf = /^\/m\/([a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62})\/install$/.exec(path)?.[1];
    if (chooseOf !== undefined && control !== undefined) {
      // "Install on forgeron.sh": sign in if needed, then pick the Organization.
      if (who === null || !who.emailVerified)
        return page(welcomePage(nonce, safeReturn(`${path}${url.search}`)), nonce);
      const share = url.searchParams.get("share");
      const organizations = (await owned(who.id)).map((o) => ({ handle: o.handle, name: o.name }));
      return page(
        installPage(
          await control.publicApp(chooseOf, share),
          { kind: "member", organizations },
          share,
          nonce,
          undefined,
          "choose",
        ),
        nonce,
      );
    }
    if (path === "/") {
      if (who === null) return page(welcomePage(nonce, "/"), nonce);
      if (!who.emailVerified) return page(verifyEmailPage(who, nonce), nonce);
      return page(overviewPage(who, await owned(who.id), domain, nonce), nonce);
    }
    if (path === "/sign-up") {
      if (who !== null) return redirect("/", NO_STORE);
      return page(signUpPage(nonce), nonce);
    }
    if (path === "/device") {
      const typed = url.searchParams.get("code") ?? "";
      // Signed out: the passkey first, then back here with the code.
      if (who === null)
        return page(
          welcomePage(nonce, safeReturn(`/device?code=${encodeURIComponent(typed)}`)),
          nonce,
        );
      return page(deviceCodePage(nonce, typed), nonce);
    }
    if (path === "/agree") {
      // `stackforge org agree` leads here: the terms, and the passkey that signs them.
      if (who === null || token === undefined)
        return page(welcomePage(nonce, safeReturn(`${path}${url.search}`)), nonce);
      if (url.searchParams.has("done")) return page(agreedPage(nonce), nonce);
      const id = url.searchParams.get("request") ?? "";
      return page(agreementPage(id, await accounts.askedAgreement(token, id), nonce), nonce);
    }
    if (path === "/authorize") {
      // Sign in with Forgeron (OAuth 2.0 with PKCE): an Organization asks who this person is.
      const org = url.searchParams.get("org") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const challenge = url.searchParams.get("challenge") ?? "";
      const name = control === undefined ? null : await control.nameOf(org);
      if (name === null || !STATE.test(state) || !CHALLENGE.test(challenge))
        return json(400, "BAD_REQUEST", "This sign-in request is not valid.");
      if (who === null || token === undefined)
        return page(welcomePage(nonce, safeReturn(`${path}${url.search}`)), nonce);
      if (!who.emailVerified || who.email === null) return page(verifyEmailPage(who, nonce), nonce);
      if (await accounts.consented(token, org)) {
        const issued = await accounts.orgCode(token, org, challenge);
        if (issued.ok) return redirect(callbackOf(org, domain, issued.code, state), NO_STORE);
      }
      return page(
        authorizePage(
          { name: who.name, handle: who.handle, email: who.email },
          { handle: org, name },
          { state, challenge },
          nonce,
        ),
        nonce,
      );
    }
    // Every other page is the console's: signed in, with a proven address.
    if (who === null || !who.emailVerified) return redirect("/", NO_STORE);
    if (path.startsWith("/developer/") && control !== undefined) {
      const reviewer = await control.isReviewer(who.id);
      const drawn = await developerRoute(
        path,
        { ...who, reviewer },
        control,
        await owned(who.id),
        nonce,
        url.origin,
      );
      if (drawn !== null) return page(drawn, nonce);
    }
    const iconOf = /^\/orgs\/([a-z][a-z0-9]{0,38})\/icon$/.exec(path);
    if (iconOf?.[1] !== undefined && control !== undefined) {
      // The avatar of an Organization of this account, never another's.
      const handle = iconOf[1];
      if (!(await owned(who.id)).some((o) => o.handle === handle))
        return json(404, "NOT_FOUND", "Nothing here.");
      const icon = await control.iconOf(handle);
      return icon === null ? json(404, "NOT_FOUND", "Nothing here.") : iconResponse(icon);
    }
    if (path === "/orgs/new") {
      const first = (await owned(who.id)).length === 0;
      return page(newOrganizationPage(domain, nonce, { first }), nonce);
    }
    const setupOf = SETUP_PATH.exec(path);
    if (setupOf?.[1] !== undefined && control !== undefined) {
      const organizations = await owned(who.id);
      const view = await setupView(door, control, organizations, setupOf[1], who, domain);
      if (view === null) return page(unknownOrganizationPage(who, organizations, nonce), nonce);
      return page(setupPage(view, stepOf(url.searchParams.get("step")), nonce), nonce);
    }
    const section = accountSectionPage(path, who, await owned(who.id), domain, nonce);
    if (section !== null) return page(section, nonce);
    const builds = BUILDS_PATH.exec(path);
    if (builds?.[1] !== undefined) {
      const organizations = await owned(who.id);
      const view = await organizationView(door, organizations, builds[1], who, domain);
      if (view === null) return page(unknownOrganizationPage(who, organizations, nonce), nonce);
      return page(
        builds[2] === undefined
          ? buildsPage(who, organizations, view, await buildsOf(door, builds[1]), nonce)
          : buildPage(who, organizations, view, await buildOf(door, builds[1], builds[2]), nonce),
        nonce,
      );
    }
    const moved = MOVED_PATH.exec(path);
    if (moved?.[1] !== undefined && moved[2] !== undefined)
      return redirect(
        `/orgs/${moved[1]}/hosting${MOVED_TO_HOSTING[moved[2]] ?? ""}`,
        NO_STORE,
        303,
      );
    const match = ORGANIZATION_PATH.exec(path);
    const hostingApp = HOSTING_APP_PATH.exec(path);
    const handle = match?.[1] ?? hostingApp?.[1];
    if (handle !== undefined) {
      const organizations = await owned(who.id);
      const view = await organizationView(door, organizations, handle, who, domain);
      if (view === null) return page(unknownOrganizationPage(who, organizations, nonce), nonce);
      const invited = url.searchParams.get("invited");
      if (match?.[2] === "/usage") view.builds = await buildsOf(door, handle);
      const section = (
        hostingApp === null ? (match?.[2] ?? "") : "/hosting/apps"
      ) as OrganizationSection;
      if (section.startsWith("/hosting") && door.orgHost !== undefined) {
        const host = door.orgHost(handle);
        const item = url.searchParams.get("item");
        const slug = hostingApp?.[2];
        view.hosting = {
          facts: await host.hosting(),
          ...(slug === undefined ? {} : { app: { slug, facts: await host.appFacts(slug) } }),
          ...(item === null ? {} : { item }),
        };
      }
      return page(
        organizationPage(
          who,
          organizations,
          view,
          nonce,
          invited === null ? {} : { done: `${invited} is invited: the link is in their mail.` },
          section,
        ),
        nonce,
      );
    }
    return json(404, "NOT_FOUND", "Nothing here.");
  }

  if (request.method !== "POST") return json(405, "METHOD_NOT_ALLOWED", "GET or POST only.");
  if (!sameOrigin(request, url)) return json(403, "FORBIDDEN", "Not from this address.");

  switch (path) {
    case "/passkey/create/options": {
      const body = await readJson(request);
      const options = await accounts.createOptions(
        text(body.handle),
        text(body.name),
        text(body.email),
      );
      return Response.json({ ...options, rpId: party.rpId }, { headers: NO_STORE });
    }
    case "/passkey/create": {
      const body = await readJson(request);
      const made = await accounts.createAccount(body.credential as RegistrationResponse, party);
      if (!made.ok) return Response.json(made, { status: 400, headers: NO_STORE });
      // The address given at sign-up gets its code at once; the next page asks for it.
      await sendEmailCode(door, accounts, made.token);
      return Response.json(
        { ok: true, account: made.account, next: "/" },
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
    case "/agree/options": {
      const body = await readJson(request);
      const options =
        token === undefined ? null : await accounts.agreementOptions(token, text(body.request));
      if (options === null) return answer({ ok: false, reason: "wrong_challenge" });
      return Response.json({ ...options, rpId: party.rpId }, { headers: NO_STORE });
    }
    case "/agree/sign": {
      const body = await readJson(request);
      if (token === undefined || control === undefined || door.orgHost === undefined)
        return answer({ ok: false, reason: "wrong_challenge" });
      const given = await accounts.signAgreement(
        token,
        body.credential as AssertionResponse,
        party,
      );
      if (!given.ok) return answer(given);
      const { org, app, domain: of, mode, fields, days, perDay } = given.asked;
      // Still theirs: an Organization may have left the account since.
      const place = await control.place(org);
      const mine = await control.organizations(given.account);
      if (place === null || !mine.some((o) => o.handle === place.organization))
        return answer({ ok: false, reason: "unknown_organization" });
      const { account, proof } = given;
      const signed = { mode, fields, proof };
      const terms = { days, perDay };
      const host = door.orgHost(place.storage);
      const agreed = await host.setAgreement(app, of, terms, account, signed);
      return answer(agreed === null ? { ok: false, reason: "not_asked" } : { ok: true });
    }
    case "/device": {
      if (who === null || token === undefined) return redirect("/device", NO_STORE, 303);
      const form = await request.formData();
      const typed = text(form.get("code"));
      const found = await accounts.deviceRequest(token, typed);
      if (!found.ok)
        return page(
          deviceCodePage(
            nonce,
            typed,
            found.reason === "too_many"
              ? "Too many wrong codes. Run stackforge login again later."
              : "No device is waiting with this code. Check it, or run stackforge login again.",
          ),
          nonce,
        );
      return page(deviceConfirmPage(found, nonce), nonce);
    }
    case "/device/answer": {
      if (who === null || token === undefined) return redirect("/device", NO_STORE, 303);
      const form = await request.formData();
      const approve = form.get("answer") === "approve";
      const answered = await accounts.answerDevice(token, text(form.get("code")), approve);
      if (!answered.ok)
        return page(deviceCodePage(nonce, "", "This code is no longer waiting."), nonce);
      return page(deviceDonePage(approve, nonce), nonce);
    }
    case "/devices/revoke": {
      if (token !== undefined) {
        const form = await request.formData();
        await accounts.revokeFromAccount(token, text(form.get("device")));
      }
      return redirect("/developer/keys", NO_STORE, 303);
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
      break;
  }

  if (who === null || token === undefined) return redirect("/", NO_STORE, 303);
  const form = await request.formData();

  const installing = /^\/m\/([a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62})\/install$/.exec(path)?.[1];
  if (installing !== undefined && control !== undefined) {
    const org = text(form.get("org"));
    const share = text(form.get("share")) || null;
    const organizations = (await owned(who.id)).map((o) => ({ handle: o.handle, name: o.name }));
    const shown = await control.publicApp(installing, share);
    if (!organizations.some((o) => o.handle === org))
      return page(
        installPage(
          shown,
          { kind: "member", organizations },
          share,
          nonce,
          "Choose one of your Organizations.",
          "choose",
        ),
        nonce,
      );
    const installed = await control.installRelease(
      org,
      installing,
      `@${who.handle}`,
      share ?? undefined,
    );
    return installed.ok
      ? redirect(`/orgs/${org}/apps`, NO_STORE, 303)
      : page(
          installPage(
            shown,
            { kind: "member", organizations },
            share,
            nonce,
            installed.message,
            "choose",
          ),
          nonce,
        );
  }

  if (path.startsWith("/developer/") && control !== undefined) {
    const back = (app: string) =>
      redirect(APP_ID.test(app) ? `/developer/apps/${app}` : "/developer/apps", NO_STORE, 303);
    const showApp = async (app: string, error: string) => {
      const found = await control.profileApp(who.id, app);
      const organizations = await owned(who.id);
      return found === null
        ? back("")
        : page(
            developerPage(
              { kind: "app", app: found, organizations, origin: url.origin, error },
              { ...who, reviewer: await control.isReviewer(who.id) },
              organizations,
              nonce,
            ),
            nonce,
          );
    };
    switch (path) {
      case "/developer/join":
        await control.joinDeveloperProgram(who.id, who.handle, text(form.get("name")));
        return redirect("/developer/apps", NO_STORE, 303);
      case "/developer/partner": {
        await control.requestPartner(who.id, text(form.get("note")));
        return redirect("/developer/apps", NO_STORE, 303);
      }
      case "/developer/review/partner": {
        if (!(await control.isReviewer(who.id))) return json(403, "FORBIDDEN", "Reviewers only.");
        await control.decidePartner(
          text(form.get("account")),
          text(form.get("answer")) === "grant",
          text(form.get("reason")),
          `@${who.handle}`,
        );
        return redirect("/developer/review", NO_STORE, 303);
      }
      case "/developer/apps/visibility": {
        const app = text(form.get("app"));
        const set = await control.setAppVisibility(
          who.id,
          app,
          text(form.get("visibility")) as Visibility,
        );
        return set.ok ? back(app) : showApp(app, set.message);
      }
      case "/developer/apps/share": {
        const app = text(form.get("app"));
        const set = await control.rotateShare(who.id, app);
        return set.ok ? back(app) : showApp(app, set.message);
      }
      case "/developer/apps/marketplace": {
        const app = text(form.get("app"));
        const asked = await control.requestMarketplace(who.id, app, text(form.get("note")));
        return asked.ok
          ? redirect(`/developer/submissions/${asked.submission.id}`, NO_STORE, 303)
          : showApp(app, asked.message);
      }
      case "/developer/apps/install": {
        const app = text(form.get("app"));
        const org = text(form.get("org"));
        if (!(await owned(who.id)).some((o) => o.handle === org)) return back(app);
        const installed = await control.installRelease(org, app, `@${who.handle}`);
        return installed.ok
          ? redirect(`/orgs/${org}/apps`, NO_STORE, 303)
          : showApp(app, installed.message);
      }
      case "/developer/submissions/withdraw": {
        const id = text(form.get("id"));
        await control.withdrawSubmission(who.id, id);
        return redirect(
          SUBMISSION.test(id) ? `/developer/submissions/${id}` : "/developer/submissions",
          NO_STORE,
          303,
        );
      }
      case "/developer/review/decide": {
        if (!(await control.isReviewer(who.id))) return json(403, "FORBIDDEN", "Reviewers only.");
        const id = text(form.get("id"));
        const decided = await control.decideSubmission(
          id,
          text(form.get("code")),
          text(form.get("reason")),
          `@${who.handle}`,
        );
        if (decided.ok)
          return redirect(`/developer/review/${decided.submission.id}`, NO_STORE, 303);
        const found = await control.submission(null, id);
        if (found === null) return redirect("/developer/review", NO_STORE, 303);
        return page(
          developerPage(
            { kind: "reviewing", submission: found, error: decided.message },
            { ...who, reviewer: true },
            await owned(who.id),
            nonce,
          ),
          nonce,
        );
      }
      default:
        return json(404, "NOT_FOUND", "Nothing here.");
    }
  }

  switch (path) {
    case "/email/send": {
      const sent = await sendEmailCode(door, accounts, token, text(form.get("email")));
      const now = await accounts.whoIs(token);
      if (sent !== null)
        return page(verifyEmailPage(now ?? who, nonce, { error: EMAIL_REFUSED[sent] }), nonce);
      return page(verifyEmailPage(now ?? who, nonce), nonce);
    }
    case "/email/verify": {
      const checked = await accounts.verifyEmail(token, text(form.get("code")));
      if (!checked.ok)
        return page(
          verifyEmailPage(who, nonce, {
            error:
              checked.reason === "email_taken"
                ? "Another account checked this address first. Use another one."
                : "This code is wrong or too old. Send a new one.",
            sent: false,
          }),
          nonce,
        );
      return redirect("/orgs/new", NO_STORE, 303);
    }
    default:
      break;
  }

  if (!who.emailVerified || who.email === null) return redirect("/", NO_STORE, 303);
  if (control === undefined || door.orgHost === undefined)
    return json(404, "NOT_FOUND", "Nothing here.");

  if (path === "/authorize") {
    const org = text(form.get("org"));
    const state = text(form.get("state"));
    const challenge = text(form.get("challenge"));
    if ((await control.nameOf(org)) === null || !STATE.test(state))
      return json(400, "BAD_REQUEST", "This sign-in request is not valid.");
    if (form.get("answer") !== "approve")
      return redirect(`${orgOrigin(org, domain)}/`, NO_STORE, 303);
    await accounts.consent(who.id, org);
    const issued = await accounts.orgCode(token, org, challenge);
    if (!issued.ok) return json(400, "BAD_REQUEST", "This sign-in request is not valid.");
    return redirect(callbackOf(org, domain, issued.code, state), NO_STORE, 303);
  }

  if (path === "/orgs/new") {
    const region = parseRegion(text(form.get("region"))) ?? DEFAULT_REGION;
    const values = { name: text(form.get("name")), handle: text(form.get("handle")), region };
    // Its apps are picked in its setup, next: none is installed here but the system ones.
    const created = await control.create({
      handle: values.handle,
      name: values.name,
      owner: who.id,
      adminEmail: who.email,
      apps: [],
      region,
    });
    if (!created.ok) {
      const first = (await owned(who.id)).length === 0;
      return page(
        newOrganizationPage(domain, nonce, {
          first,
          values,
          error: CREATE_REFUSED[created.reason],
        }),
        nonce,
      );
    }
    // Its first admin is this account's own proven address, invited: its creator agrees that it
    // knows who they are. Its setup comes next; its last step goes in with Sign in with Forgeron.
    await accounts.consent(who.id, created.organization.handle);
    return redirect(`/orgs/${created.organization.handle}/setup`, NO_STORE, 303);
  }

  const match = /^\/orgs\/([a-z][a-z0-9]{0,38})\/([a-z/-]+)$/.exec(path);
  const handle = match?.[1];
  const action = match?.[2];
  const organizations = await owned(who.id);
  if (handle === undefined || !organizations.some((o) => o.handle === handle))
    return page(unknownOrganizationPage(who, organizations, nonce), nonce);
  const org = door.orgHost(handle);
  const base = `/orgs/${handle}`;
  const fail = async (error: string) => {
    const view = await organizationView(door, organizations, handle, who, domain);
    return view === null
      ? page(unknownOrganizationPage(who, organizations, nonce), nonce)
      : page(
          organizationPage(who, organizations, view, nonce, { error }, sectionOf(action)),
          nonce,
        );
  };

  const step = (next: SetupStep) => redirect(`${base}/setup?step=${next}`, NO_STORE, 303);
  const failSetup = async (at: SetupStep, error: string) => {
    const view = await setupView(door, control, organizations, handle, who, domain);
    return view === null
      ? page(unknownOrganizationPage(who, organizations, nonce), nonce)
      : page(setupPage(view, at, nonce, error), nonce);
  };

  switch (action) {
    case "setup/icon": {
      // Continue with no file chosen moves on: the icon can wait.
      const icon = await readIcon(form.get("icon"));
      if (typeof icon === "string") return failSetup("icon", ICON_REFUSED[icon]);
      if (icon !== undefined) await control.setIcon(handle, who.id, icon);
      return step("apps");
    }
    case "setup/icon/remove":
      await control.setIcon(handle, who.id, null);
      return step("icon");
    case "setup/apps": {
      const wanted = new Set(form.getAll("app").map((a) => text(a)));
      const released = new Set((await control.marketplace()).map((a) => a.app_id));
      const installed = new Set((await org.apps()).map((a) => a.app));
      for (const s of STARTERS) {
        if (!wanted.has(s.id) || !released.has(s.id) || installed.has(s.id)) continue;
        const done = await control.installBaseApp(handle, s.id);
        if (!done.ok) return failSetup("apps", `${s.name} could not be installed: ${done.message}`);
      }
      return step("people");
    }
    case "setup/people": {
      const typed = text(form.get("emails"))
        .split(ADDRESSES)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e !== "");
      const wrong = typed.filter((e) => !MAIL.test(e));
      if (wrong.length > 0)
        return failSetup("people", `Check ${wrong.slice(0, 3).join(", ")}: not a mail address.`);
      const by = await org.memberByEmail(who.email);
      const teams = form.get("role") === "admin" ? [ADMIN_TEAM] : [];
      const pending = new Set((await org.pendingInvitations()).map((i) => i.email));
      const named = organizations.find((o) => o.handle === handle)?.name ?? handle;
      for (const email of new Set(typed)) {
        if (pending.has(email) || (await org.memberByEmail(email)) !== null) continue;
        const invited = await org.invite(email, teams, by?.id ?? null);
        await door.mail?.(handle, {
          to: invited.email,
          subject: `You are invited to ${named}`,
          text: `${who.name} (@${who.handle}) invited you to ${named} on Forgeron Cloud${teams.length > 0 ? ", as an admin" : ""}.\n\nJoin within 7 days: ${orgOrigin(handle, domain)}/invite?token=${invited.token}\n`,
        });
      }
      return step("ready");
    }
    case "setup/hide":
      // Skipping the setup, or hiding its card: the console no longer offers it.
      await control.hideSetup(handle, who.id);
      return redirect(base, NO_STORE, 303);
    case "join": {
      // The owner goes in as its admin by Sign in with Forgeron: invited first if not a member.
      const email = who.email.toLowerCase();
      const pending = (await org.pendingInvitations()).some((i) => i.email === email);
      if ((await org.memberByEmail(email)) === null && !pending)
        await org.invite(email, [ADMIN_TEAM], null);
      await accounts.consent(who.id, handle);
      return redirect(forgeronStartOf(handle, domain), NO_STORE, 303);
    }
    case "methods/forgeron": {
      await org.setSignInMethod("forgeron", form.get("on") === "on");
      return redirect(`${base}/settings`, NO_STORE, 303);
    }
    case "icon": {
      const icon = await readIcon(form.get("icon"));
      if (icon === undefined) return fail("Choose an image first.");
      if (typeof icon === "string") return fail(ICON_REFUSED[icon]);
      await control.setIcon(handle, who.id, icon);
      return redirect(`${base}/settings`, NO_STORE, 303);
    }
    case "icon/remove": {
      await control.setIcon(handle, who.id, null);
      return redirect(`${base}/settings`, NO_STORE, 303);
    }
    case "default-app": {
      const slug = text(form.get("app"));
      if (!(await org.setDefaultApp(slug === "" ? null : slug)))
        return fail("That app is not live.");
      return redirect(`${base}/settings`, NO_STORE, 303);
    }
    case "mcp/classic": {
      await org.setMcpClassic(form.get("on") === "on");
      return redirect(`${base}/settings/mcp`, NO_STORE, 303);
    }
    case "mcp/disconnect": {
      const by = await org.memberByEmail(who.email);
      await org.revokeMcpConnection(text(form.get("connection")), by?.id ?? null);
      return redirect(`${base}/settings/mcp`, NO_STORE, 303);
    }
    case "invite": {
      const email = text(form.get("email")).trim().toLowerCase();
      if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(email)) return fail("Type a mail address.");
      if ((await org.memberByEmail(email)) !== null) return fail(`${email} is already a member.`);
      const by = await org.memberByEmail(who.email);
      const teams = form.get("role") === "admin" ? [ADMIN_TEAM] : [];
      const invited = await org.invite(email, teams, by?.id ?? null);
      const named = organizations.find((o) => o.handle === handle)?.name ?? handle;
      await door.mail?.(handle, {
        to: invited.email,
        subject: `You are invited to ${named}`,
        text: `${who.name} (@${who.handle}) invited you to ${named} on Forgeron Cloud${teams.length > 0 ? ", as an admin" : ""}.\n\nJoin within 7 days: ${orgOrigin(handle, domain)}/invite?token=${invited.token}\n`,
      });
      return redirect(
        `${base}/settings/members?invited=${encodeURIComponent(invited.email)}`,
        NO_STORE,
        303,
      );
    }
    case "invitations/revoke":
      await org.revokeInvitation(text(form.get("invitation")));
      return redirect(`${base}/settings/members`, NO_STORE, 303);
    case "members/disable":
    case "members/enable": {
      const person = text(form.get("person"));
      const people = await org.people();
      const target = people.find((p) => p.id === person);
      if (target === undefined) return fail("No such member.");
      const enable = action === "members/enable";
      if (!enable) {
        if (target.email === who.email) return fail("You cannot disable yourself.");
        const admins = people.filter((p) => !p.disabled && p.teams.includes(ADMIN_TEAM));
        if (target.teams.includes(ADMIN_TEAM) && admins.length <= 1)
          return fail("This is the last admin: make someone else admin first.");
      }
      await org.setActive(person, enable);
      return redirect(`${base}/settings/members`, NO_STORE, 303);
    }
    default:
      return json(404, "NOT_FOUND", "Nothing here.");
  }
}

const CREATE_REFUSED: Record<CreateRefusal, string> = {
  invalid_handle: "The address takes lowercase letters and digits, starting with a letter.",
  reserved_handle: "This address is kept for Forgeron Cloud itself. Choose another.",
  handle_taken: "This address is taken. Choose another.",
  invalid_name: "Give the organization a name of at most 100 characters.",
  invalid_email: "Your account's address cannot be its admin's. Check it in your account.",
  region_unavailable: "This region is not open yet. Choose Europe.",
};

type EmailRefusal = "bad_email" | "email_taken" | "too_many" | "verified" | "unknown_session";

const EMAIL_REFUSED: Record<EmailRefusal, string> = {
  bad_email: "Check the address.",
  email_taken: "An account already uses this address.",
  too_many: `${EMAIL_CODE.perHour} codes were sent this hour: wait a little, or use the last one.`,
  verified: "This address is already checked.",
  unknown_session: "Sign in again.",
};

/** Sends the code of the account's address (or of `email`): `null` when it went. */
async function sendEmailCode(
  door: AccountDoor,
  accounts: DurableObjectStub<AccountsObject>,
  token: string,
  email?: string,
): Promise<EmailRefusal | null> {
  const made = await accounts.emailCode(token, email === "" ? undefined : email);
  if (!made.ok) return made.reason;
  await door.mail?.(CONSOLE, {
    to: made.to,
    subject: `${made.code} is your Forgeron Cloud code`,
    text: [
      `Hello ${made.name},`,
      "",
      `Your code to check this address for Forgeron Cloud: ${made.code}`,
      "",
      `It works for ${EMAIL_CODE.seconds / 60} minutes. If you did not ask for it, ignore this mail.`,
    ].join("\n"),
  });
  return null;
}

/** The latest deploys of an Organization, as the Builds page lists them. */
async function buildsOf(door: AccountDoor, handle: string): Promise<BuildSummary[]> {
  if (door.orgHost === undefined || door.deploys === undefined) return [];
  const deploys = door.deploys;
  const recorded = await door.orgHost(handle).deploys(30);
  const found = await Promise.all(
    recorded.map(async (r): Promise<BuildSummary | null> => {
      try {
        const d = await deploys.deploy(r.id).view();
        if (d.organization !== handle) return null;
        return {
          id: d.id,
          app: d.app,
          state: d.state,
          ...(d.version === undefined ? {} : { version: d.version }),
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          ...(d.error === undefined ? {} : { error: `${d.error.code} ${d.error.message}` }),
        };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((b): b is BuildSummary => b !== null);
}

/** One deploy of an Organization with its events, moved forward first; `null` if not its own. */
async function buildOf(door: AccountDoor, handle: string, id: string) {
  if (door.orgHost === undefined || door.deploys === undefined) return null;
  const recorded = await door.orgHost(handle).deploys(100);
  if (!recorded.some((r) => r.id === id)) return null;
  const stub = door.deploys.deploy(id);
  try {
    const deploy = await stub.advance();
    if (deploy.organization !== handle) return null;
    const events: DeployEvent[] = [];
    for (let page = 0; page < 5; page += 1) {
      const next = await stub.events(events.at(-1)?.seq ?? 0, 1000);
      events.push(...next);
      if (next.length < 1000) break;
    }
    return { deploy, events };
  } catch {
    return null;
  }
}

/** An Organization of the account as its setup shows it; `null` when not one of its own. */
async function setupView(
  door: AccountDoor,
  control: DurableObjectStub<ControlObject>,
  organizations: ConsoleOrganization[],
  handle: string,
  who: AccountView,
  domain: string,
): Promise<SetupView | null> {
  const found = organizations.find((o) => o.handle === handle);
  if (found === undefined || door.orgHost === undefined || !NAME.test(handle)) return null;
  const org = door.orgHost(handle);
  const [apps, people, invitations, released] = await Promise.all([
    org.apps(),
    org.people(),
    org.pendingInvitations(),
    control.marketplace(),
  ]);
  const has = new Set(apps.map((a) => a.app));
  const ready = new Set(released.map((a) => a.app_id));
  const members = people.filter((p) => p.kind === "member" && !p.disabled);
  const me = who.email === null ? null : who.email.toLowerCase();
  return {
    handle,
    name: found.name,
    icon: found.icon === true,
    signIn: orgOrigin(handle, domain),
    joined: me !== null && members.some((p) => p.email === me),
    account: { name: who.name },
    apps: STARTERS.map((s) => ({ id: s.id, available: ready.has(s.id), installed: has.has(s.id) })),
    members: [
      who.name,
      ...members.filter((p) => p.email !== me).map((p) => p.name ?? p.email ?? ""),
    ],
    invited: invitations.filter((i) => i.email !== me).map((i) => i.email),
  };
}

/** An Organization of the account as its page shows it; `null` when not one of its own. */
async function organizationView(
  door: AccountDoor,
  organizations: ConsoleOrganization[],
  handle: string,
  who: AccountView,
  domain: string,
): Promise<OrganizationView | null> {
  const found = organizations.find((o) => o.handle === handle);
  if (found === undefined || door.orgHost === undefined || !NAME.test(handle)) return null;
  const org = door.orgHost(handle);
  const [apps, people, invitations, methods, links, classic, connections, log] = await Promise.all([
    org.apps(),
    org.people(),
    org.pendingInvitations(),
    org.signInMethods(),
    org.accountLinks(),
    org.mcpClassic(),
    org.mcpConnections(),
    org.mcpLog(30),
  ]);
  const nameOf = (id: string) => {
    const p = people.find((q) => q.id === id);
    return p === undefined ? id : (p.name ?? p.email ?? id);
  };
  const me = who.email === null ? null : who.email.toLowerCase();
  return {
    ...found,
    signIn: orgOrigin(handle, domain),
    joined: me !== null && people.some((p) => p.email === me),
    forgeron: methods.forgeron,
    defaultApp: await org.defaultApp(),
    mcp: {
      classic,
      connections: connections.map((c) => ({
        id: c.id,
        who: nameOf(c.person),
        client: c.clientName,
        created: c.created,
        used: c.used,
      })),
      log: log.map((l) => ({ at: l.at, who: nameOf(l.person), op: l.op, detail: l.detail })),
    },
    apps: apps.map((a) => ({
      app: a.app,
      slug: a.slug,
      url: `${appOrigin(a.slug, handle, domain)}/`,
      version: a.version,
      live: a.digest !== null,
      pending: a.pending,
    })),
    members: people
      .filter((p) => p.kind === "member")
      .map((p) => ({
        id: p.id,
        name: p.name ?? "",
        email: p.email,
        admin: p.teams.includes(ADMIN_TEAM),
        disabled: p.disabled,
        linked: p.id in links,
      })),
    invitations: invitations.map((i) => ({
      id: i.id,
      email: i.email,
      admin: i.teams.includes(ADMIN_TEAM),
      expires: i.expires,
    })),
  };
}

const SUBMISSION = /^sub_[0-9A-HJKMNP-TV-Z]{26}$/;
const APP_ID = /^[a-z][a-z0-9-]{0,38}\.[a-z][a-z0-9-]{0,62}$/;

/** The Developer Program's pages: Apps, one app, Submissions and one of them, the review queue. */
async function developerRoute(
  path: string,
  who: ConsoleAccount & { id: string },
  control: DurableObjectStub<ControlObject>,
  organizations: ConsoleOrganization[],
  nonce: string,
  origin: string,
): Promise<Parameters<typeof html>[0] | null> {
  const draw = (p: DeveloperPage) => developerPage(p, who, organizations, nonce);
  if (path === "/developer/apps" || path === "/developer/submissions") {
    const profile = await control.profileOf(who.id);
    const submissions = await control.submissionsOf(who.id);
    const view = {
      developer: profile.developer,
      apps: profile.apps,
      partner: await control.partnerOf(who.id),
      submissions,
      handle: who.handle,
      name: who.name,
    };
    return draw({ kind: path === "/developer/apps" ? "apps" : "submissions", view });
  }
  const appId = /^\/developer\/apps\/([^/]+)$/.exec(path)?.[1];
  if (appId !== undefined && APP_ID.test(appId)) {
    const found = await control.profileApp(who.id, appId);
    return found === null
      ? null
      : draw({
          kind: "app",
          app: found,
          organizations: organizations.map((o) => ({ handle: o.handle, name: o.name })),
          origin,
        });
  }
  const mine = /^\/developer\/submissions\/(sub_[0-9A-HJKMNP-TV-Z]{26})$/.exec(path)?.[1];
  if (mine !== undefined) {
    const found = await control.submission(who.id, mine);
    return found === null ? null : draw({ kind: "submission", submission: found });
  }
  if (path === "/developer/review" || path.startsWith("/developer/review/")) {
    if (who.reviewer !== true) return null;
    if (path === "/developer/review")
      return draw({
        kind: "review",
        ...(await control.reviewQueue()),
        partners: await control.partnerQueue(),
      });
    const id = /^\/developer\/review\/(sub_[0-9A-HJKMNP-TV-Z]{26})$/.exec(path)?.[1];
    const found = id === undefined ? null : await control.submission(null, id);
    return found === null ? null : draw({ kind: "reviewing", submission: found });
  }
  return null;
}
