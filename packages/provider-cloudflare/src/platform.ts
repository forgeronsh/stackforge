/**
 * The platform worker of Forgeron Cloud, as deployed (`wrangler.jsonc` next to this package): the
 * hosts on Durable Objects, the developer accounts, the control plane and the front door. App code runs the way `SF_APP_CODE` says (see code.ts): `loader` on any
 * Workers Paid account, `namespace` on Workers for Platforms. Nothing else changes between the
 * two.
 *
 * Builds are not here: the builder runs in a container, with its Seal Worker and the public log of
 * seals, deployed apart.
 */
import type { TrustEnvelope } from "@stackforge/contracts/trust";
import { euStub } from "./jurisdiction.ts";
import { AccountsObject, type AccountBindings } from "./accounts.ts";
import { r2BackupStore, type BackupStore } from "./backup.ts";
import { appCode, codeMode, readCode, type CodeBindings } from "./code.ts";
import { ControlObject, type ControlBindings } from "./control.ts";
import type { BuildObject } from "./builds.ts";
import { DeployObject, r2BlobStore, type DeployOrgHost } from "./deploys.ts";
import { storeAssets } from "./assets.ts";
import type { MarketplaceApp } from "@stackforge/host-core";
import { orgOrigin } from "./address.ts";
import { bridgeDispatch } from "./dispatch.ts";
import { frontDoor, type Door } from "./door.ts";
import {
  AppHostObject as BaseAppHost,
  type AppCode,
  type BridgeTarget,
  type CapabilityProps,
  type HostBindings,
  domainsOf,
} from "./hosts.ts";
import { onMail, onMailEvents, type ComingMail } from "./mail-door.ts";
import type { MailEvent } from "./mail-provider.ts";
import { emailServiceMailer, type AppMailer } from "./mail-queue.ts";
import type { PlatformMail } from "./http.ts";
import type { InstallPlace } from "./grants.ts";
import { placeOfDomain } from "./own-domains.ts";
import { OrgHostObject as BaseOrgHost, type RevokedVersion } from "./org.ts";

export { AccountsObject } from "./accounts.ts";
export { DeployObject } from "./deploys.ts";
export { ControlObject } from "./control.ts";
export { AppLogTail } from "./app-log-tail.ts";
export { DatabaseObject, HostCapability } from "./hosts.ts";

export interface PlatformBindings
  extends
    HostBindings,
    Omit<ControlBindings, keyof AccountBindings>,
    AccountBindings,
    CodeBindings {
  /** The domain Organizations live under: `<app>-<org>.<domain>`. */
  SF_DOMAIN: string;
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  SF_ACCOUNTS: DurableObjectNamespace<AccountsObject>;
  SF_CONTROL: DurableObjectNamespace<ControlObject>;
  /** The deploys (C7), one object each, and the files they send, by digest. */
  SF_DEPLOY?: DurableObjectNamespace<DeployObject>;
  SF_BLOB_BUCKET?: R2Bucket;
  /**
   * The Builds service (P2-19), deployed apart with its containers and Seal Worker. Unbound, a
   * deploy uploads and then stops at its build with SF7004.
   */
  SF_BUILD?: DurableObjectNamespace<BuildObject>;
  /** Installed versions' code by digest (`loader` mode). */
  SF_CODE_BUCKET?: R2Bucket;
  /** Sealed backups of the Organizations, kept 30 days. */
  SF_BACKUP_BUCKET?: R2Bucket;
  /** Sends the platform's mail (sign-in codes, invitations): Email Service's `send_email`. */
  SF_EMAIL?: SendEmail;
  /** The address the platform's mail comes from, on a domain onboarded to send mail. */
  SF_MAIL_FROM?: string;
  /**
   * The domain the apps' mails come from (`<app>-<org>@<domain>`), onboarded to send mail apart
   * from SF_MAIL_FROM's, so that an app never costs the sign-in codes their reputation. Absent,
   * nothing an app sends leaves: its host keeps the mails (`captured`).
   */
  SF_APP_MAIL_DOMAIN?: string;
  /**
   * `1` on a test deployment without SF_EMAIL: the platform's mail goes to the Worker's logs
   * instead, sign-in codes included, as `stackforge serve` prints them in its terminal.
   */
  SF_MAIL_TO_LOG?: string;
  /** The operator's token for `/v1/operator/*` (system apps, reconcile): a secret. */
  SF_OPERATOR_TOKEN?: string;
}

const bucket = (b: R2Bucket | undefined): BackupStore | null =>
  b === undefined ? null : r2BackupStore(b);

/** An installed app's host, which finds its code for timers and crons as the door does. */
export class AppHostObject extends BaseAppHost {
  /** Where the code is kept; the tests' platform worker overrides it. */
  protected codeStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_CODE_BUCKET);
  }

  protected override backupBucket(): R2Bucket | undefined {
    return (this.env as PlatformBindings).SF_BACKUP_BUCKET;
  }

  protected override backupStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_BACKUP_BUCKET);
  }

  protected override appCode(digest = this.codeDigest()): AppCode | null {
    return digest === null
      ? null
      : appCode(this.env as PlatformBindings, this.codeStore(), digest, this.hostName());
  }

  protected override async computeScript(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const digest = this.codeDigest();
    const store = this.codeStore();
    if (digest === null || store === null) return null;
    const module = (await readCode(store, digest)).modules[path.slice("worker/".length)];
    return typeof module === "object" && "data" in module ? new Uint8Array(module.data) : null;
  }

  protected override platformMail(org: string, message: PlatformMail): Promise<void> {
    return sendMail(this.env as PlatformBindings, org, message);
  }

  protected override mailer({ org, app }: { org: string; app: string }): AppMailer | null {
    const { SF_EMAIL: email, SF_APP_MAIL_DOMAIN: domain } = this.env as PlatformBindings;
    return email === undefined || domain === undefined
      ? null
      : emailServiceMailer(email, domain, org, app);
  }

  protected override async noteMailLabel(label: string): Promise<void> {
    const { SF_CONTROL: control } = this.env as PlatformBindings;
    await control.get(control.idFromName("control")).noteMailLabel(label);
  }

  protected override async servedHere(host: string): Promise<boolean> {
    const env = this.env as PlatformBindings;
    if (env.SF_DOMAINS_ZONE === undefined) return false;
    const control = env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control"));
    return (await placeOfDomain(control, host)) !== null;
  }

  protected override runIn(target: BridgeTarget, request: Request): Promise<Response> {
    const env = this.env as PlatformBindings;
    const exports = (this.ctx as unknown as PlatformContext).exports;
    return bridgeDispatch(
      target,
      request,
      env,
      exports,
      appCode(env, this.codeStore(), target.digest, target.host),
      (work) => this.ctx.waitUntil(work),
    );
  }
}

export class OrgHostObject extends BaseOrgHost {
  protected override backupStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_BACKUP_BUCKET);
  }

  protected override systemStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_BLOB_BUCKET);
  }

  protected override async marketplaceCatalog(): Promise<MarketplaceApp[]> {
    const env = this.env as PlatformBindings;
    const control = env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control"));
    const [base, listed] = await Promise.all([control.marketplace(), control.listings()]);
    return [
      ...base.map((a) => ({
        app_id: a.app_id,
        name: a.name,
        summary: a.summary,
        version: a.version,
        publisher: "forgeron",
        permissions: a.permissions,
      })),
      // The developers' apps, as Forgeron published them after their review.
      ...listed.map((l) => ({
        app_id: l.app_id,
        name: l.about.name,
        summary: l.about.summary,
        version: l.version,
        publisher: l.publisher,
        permissions: l.about.permissions,
      })),
    ];
  }

  protected override async installMarketplaceApp(
    app: string,
    by: string,
  ): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
    const env = this.env as PlatformBindings;
    const control = env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control"));
    return app.startsWith("forgeron.")
      ? control.installBaseApp(this.address(), app)
      : control.installListing(this.address(), app, by);
  }

  protected override async mailInvitation(
    handle: string,
    invitation: { email: string; token: string; by: string; teams: string[] },
  ): Promise<void> {
    const env = this.env as PlatformBindings;
    const by = this.person(invitation.by);
    const who = by?.name ?? by?.email ?? "An administrator";
    await sendMail(env, handle, {
      to: invitation.email,
      subject: `You are invited to ${handle}`,
      text: `${who} invited you to ${handle} on Forgeron Cloud${invitation.teams.includes("admin") ? ", as an admin" : ""}.\n\nJoin within 7 days: ${orgOrigin(handle, env.SF_DOMAIN)}/invite?token=${invitation.token}\n`,
    });
  }

  protected override async mailRevoked(
    handle: string,
    admins: string[],
    versions: RevokedVersion[],
  ): Promise<void> {
    const env = this.env as PlatformBindings;
    const apps = [...new Set(versions.map((v) => v.app))];
    const lines = versions.map(
      (v) =>
        `- ${v.app} ${v.version}: ${REASONS[v.reason] ?? v.reason}${v.paused ? " (paused)" : ""}`,
    );
    const paused = versions.some((v) => v.paused)
      ? " except the paused ones, whose pages, jobs, webhooks and mails are stopped. Their data is kept, and another version starts them again"
      : "";
    const mail = (to: string) =>
      sendMail(env, handle, {
        to,
        subject: `Forgeron revoked ${apps.length === 1 ? apps[0] : `${apps.length} apps`} in ${handle}`,
        text: `Forgeron took back something these installed versions stand on:\n\n${lines.join("\n")}\n\nThey can no longer be installed or come back. Those in service still run${paused}: open Administration to update or replace them.\n\n${orgOrigin(handle, env.SF_DOMAIN)}\n`,
      });
    // One bad address must not keep the others from knowing, nor write to them again each day.
    const sent = await Promise.allSettled(admins.map(mail));
    const failed = sent.filter((r) => r.status === "rejected");
    if (failed.length === sent.length) throw failed[0]?.reason;
  }

  protected override async latestRevocations(): Promise<unknown> {
    const env = this.env as PlatformBindings;
    return env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control")).revocations();
  }

  protected override async grantsFor(place: InstallPlace): Promise<TrustEnvelope[]> {
    const env = this.env as PlatformBindings;
    return env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control")).grantsFor(place);
  }

  protected override codeStore(): BackupStore | null {
    const env = this.env as PlatformBindings;
    // On Workers for Platforms, the namespace keeps the code; a bucket is only for the loader.
    return env.SF_APP_CODE === "namespace" ? null : bucket(env.SF_CODE_BUCKET);
  }
}

/** Why something was revoked, as its admins read it. */
const REASONS: Record<string, string> = {
  "key-compromise": "a signing key was stolen",
  superseded: "a newer key or certificate replaces the one it was signed with",
  "left-organization": "its developer left the organization",
  policy: "it breaks Forgeron's rules",
  malware: "it does harm",
  vulnerability: "it has a security flaw",
  "right-withdrawn": "an exceptional permission was taken back",
  "account-closed": "its developer's account is closed",
};

/** The platform's mail: sent from `SF_MAIL_FROM`, or to the logs of a test deployment. */
async function sendMail(env: PlatformBindings, org: string, message: PlatformMail) {
  if (env.SF_EMAIL !== undefined && env.SF_MAIL_FROM !== undefined) {
    await env.SF_EMAIL.send({
      from: { name: "Forgeron", email: env.SF_MAIL_FROM },
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    return;
  }
  if (env.SF_MAIL_TO_LOG === "1") {
    console.log(JSON.stringify({ mail: { org, ...message } }));
    return;
  }
  throw new Error(
    "No mail is sent: bind SF_EMAIL with SF_MAIL_FROM, or set SF_MAIL_TO_LOG=1 on a test deployment",
  );
}

/** An app listed in its Organization before any version of it is live. */
const NOTHING_LIVE: AppCode = {
  entrypoint: () => ({
    fetch: async (request) => {
      // The path only, never the query: it can hold personal data.
      console.error(
        JSON.stringify({
          source: "platform",
          event: "app.nothing_live",
          host: request.headers.get("host") ?? new URL(request.url).host,
          requestId: request.headers.get("x-stackforge-request-id"),
          path: new URL(request.url).pathname,
        }),
      );
      return Response.json(
        { ok: false, error: { code: "UNAVAILABLE", message: "This app is not available." } },
        { status: 503 },
      );
    },
  }),
};

type PlatformContext = ExecutionContext & {
  exports: {
    HostCapability(o: { props: CapabilityProps }): unknown;
  };
};

/** The front door over these bindings; `codeStore` is the loader's, the tests give their own. */
export function platformDoor(
  env: PlatformBindings,
  ctx: PlatformContext,
  codeStore: BackupStore | null = bucket(env.SF_CODE_BUCKET),
): Door {
  return {
    ...(domainsOf(env) ?? { domain: env.SF_DOMAIN }),
    orgHost: (org) => euStub(env.SF_ORG_HOST, org),
    accounts: () => env.SF_ACCOUNTS.get(env.SF_ACCOUNTS.idFromName("accounts")),
    control: () => env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control")),
    appHost: (name) => euStub(env.SF_APP_HOST, name),
    code: (org, app, digest) =>
      digest === null ? NOTHING_LIVE : appCode(env, codeStore, digest, `${org}/${app}`),
    capability: (props) => ctx.exports.HostCapability({ props }),
    later: (work) => ctx.waitUntil(work),
    ...(codeStore === null ? {} : { assets: storeAssets(codeStore) }),
    ...(env.SF_BLOB_BUCKET === undefined || env.SF_BACKUP_KEY === undefined
      ? {}
      : { files: { secret: env.SF_BACKUP_KEY, bucket: env.SF_BLOB_BUCKET } }),
    mail: (org, message) => sendMail(env, org, message),
    ...(env.SF_OPERATOR_TOKEN === undefined ? {} : { operatorToken: env.SF_OPERATOR_TOKEN }),
    ...deploysOf(env),
  };
}

/** The deploy API's reach, when the deploys are bound. */
function deploysOf(env: PlatformBindings): Pick<Door, "deploys"> {
  const ns = env.SF_DEPLOY;
  if (ns === undefined) return {};
  const blobs = env.SF_BLOB_BUCKET;
  return {
    deploys: {
      deploy: (id) => ns.get(ns.idFromName(id)),
      blobs: () => (blobs === undefined ? null : r2BlobStore(blobs)),
      orgHost: (org) => euStub(env.SF_ORG_HOST, org) as unknown as DeployOrgHost,
    },
  };
}

export default {
  async fetch(request: Request, env: PlatformBindings, ctx: PlatformContext): Promise<Response> {
    // A deploy without what its mode needs answers nothing rather than half.
    codeMode(env);
    return frontDoor(request, platformDoor(env, ctx));
  },

  /** A mail for an address of an app (Email Routing's catch-all of SF_APP_MAIL_DOMAIN). */
  async email(
    message: ComingMail & Pick<ForwardableEmailMessage, "setReject">,
    env: PlatformBindings,
    ctx: PlatformContext,
  ): Promise<void> {
    await onMail(message, env.SF_APP_MAIL_DOMAIN, platformDoor(env, ctx));
  },

  /** What became of the apps' mails (Email Sending's event subscription, through a queue). */
  async queue(
    batch: Pick<MessageBatch<MailEvent>, "messages">,
    env: PlatformBindings,
    ctx: PlatformContext,
  ): Promise<void> {
    await onMailEvents(batch, platformDoor(env, ctx));
  },
};
