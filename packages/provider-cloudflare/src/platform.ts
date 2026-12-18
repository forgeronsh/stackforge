/**
 * The platform worker of Forgeron Cloud, as deployed (`wrangler.jsonc` next to this package): the
 * hosts on Durable Objects, the developer accounts, the control plane and the front door. App code runs the way `SF_APP_CODE` says (see code.ts): `loader` on any
 * Workers Paid account, `namespace` on Workers for Platforms. Nothing else changes between the
 * two.
 *
 * Builds are not here: the builder runs in a container, with its Seal Worker and the public log of
 * seals, deployed apart.
 */
import { AccountsObject, type AccountBindings } from "./accounts.ts";
import { r2BackupStore, type BackupStore } from "./backup.ts";
import { appCode, codeMode, type CodeBindings } from "./code.ts";
import { ControlObject, type ControlBindings } from "./control.ts";
import { frontDoor, type Door } from "./door.ts";
import {
  AppHostObject as BaseAppHost,
  type AppCode,
  type CapabilityProps,
  type HostBindings,
} from "./hosts.ts";
import type { PlatformMail } from "./http.ts";
import { OrgHostObject as BaseOrgHost } from "./org.ts";

export { AccountsObject } from "./accounts.ts";
export { ControlObject } from "./control.ts";
export { DatabaseObject, HostCapability } from "./hosts.ts";

export interface PlatformBindings
  extends HostBindings, ControlBindings, AccountBindings, CodeBindings {
  /** The domain Organizations live under: `<app>-<org>.<domain>`, `console.<domain>`. */
  SF_DOMAIN: string;
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  SF_ACCOUNTS: DurableObjectNamespace<AccountsObject>;
  SF_CONTROL: DurableObjectNamespace<ControlObject>;
  /** Installed versions' code by digest (`loader` mode). */
  SF_CODE_BUCKET?: R2Bucket;
  /** Sealed backups of the Organizations, kept 30 days. */
  SF_BACKUP_BUCKET?: R2Bucket;
  /** Sends the platform's mail (sign-in codes, invitations): Email Service's `send_email`. */
  SF_EMAIL?: SendEmail;
  /** The address the platform's mail comes from, on a domain onboarded to send mail. */
  SF_MAIL_FROM?: string;
  /**
   * `1` on a test deployment without SF_EMAIL: the platform's mail goes to the Worker's logs
   * instead, sign-in codes included, as `stackforge serve` prints them in its terminal.
   */
  SF_MAIL_TO_LOG?: string;
}

const bucket = (b: R2Bucket | undefined): BackupStore | null =>
  b === undefined ? null : r2BackupStore(b);

/** An installed app's host, which finds its code for timers and crons as the door does. */
export class AppHostObject extends BaseAppHost {
  /** Where the code is kept; the tests' platform worker overrides it. */
  protected codeStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_CODE_BUCKET);
  }

  protected override appCode(): AppCode | null {
    const digest = this.codeDigest();
    return digest === null ? null : appCode(this.env as PlatformBindings, this.codeStore(), digest);
  }
}

export class OrgHostObject extends BaseOrgHost {
  protected override backupStore(): BackupStore | null {
    return bucket((this.env as PlatformBindings).SF_BACKUP_BUCKET);
  }

  protected override codeStore(): BackupStore | null {
    const env = this.env as PlatformBindings;
    // On Workers for Platforms, the namespace keeps the code; a bucket is only for the loader.
    return env.SF_APP_CODE === "namespace" ? null : bucket(env.SF_CODE_BUCKET);
  }
}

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
    fetch: async () =>
      Response.json(
        { ok: false, error: { code: "UNAVAILABLE", message: "This app is not available." } },
        { status: 503 },
      ),
  }),
};

type PlatformContext = ExecutionContext & {
  exports: { HostCapability(o: { props: CapabilityProps }): unknown };
};

/** The front door over these bindings; `codeStore` is the loader's, the tests give their own. */
export function platformDoor(
  env: PlatformBindings,
  ctx: PlatformContext,
  codeStore: BackupStore | null = bucket(env.SF_CODE_BUCKET),
): Door {
  return {
    domain: env.SF_DOMAIN,
    orgHost: (org) => env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(org)),
    accounts: () => env.SF_ACCOUNTS.get(env.SF_ACCOUNTS.idFromName("accounts")),
    control: () => env.SF_CONTROL.get(env.SF_CONTROL.idFromName("control")),
    appHost: (name) => env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(name)),
    code: (_org, _app, digest) =>
      digest === null ? NOTHING_LIVE : appCode(env, codeStore, digest),
    capability: (props) => ctx.exports.HostCapability({ props }),
    mail: (org, message) => sendMail(env, org, message),
  };
}

export default {
  async fetch(request: Request, env: PlatformBindings, ctx: PlatformContext): Promise<Response> {
    // A deploy without what its mode needs answers nothing rather than half.
    codeMode(env);
    return frontDoor(request, platformDoor(env, ctx));
  },
};
