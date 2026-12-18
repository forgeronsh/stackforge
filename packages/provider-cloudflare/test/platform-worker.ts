/**
 * The deployed platform worker (src/platform.ts) for the tests, with three stand-ins workerd has
 * no binding for: the code bucket is a Durable Object's storage, Email Service keeps what it is
 * given, and a request that says `x-test-mode: namespace` gets a dispatch namespace whose scripts
 * are the same kept code. The
 * hosts and the door are the platform's own.
 */
import { DurableObject } from "cloudflare:workers";

import type { BackupStore } from "../src/backup.ts";
import { readCode, scriptName } from "../src/code.ts";
import { frontDoor } from "../src/door.ts";
import type { CapabilityProps } from "../src/hosts.ts";
import {
  AppHostObject as PlatformAppHost,
  OrgHostObject as PlatformOrgHost,
  platformDoor,
  type PlatformBindings,
} from "../src/platform.ts";

export { DatabaseObject, HostCapability } from "../src/platform.ts";

interface Env extends PlatformBindings {
  SF_TEST_BUCKET: DurableObjectNamespace<CodeBucket>;
}

/** An R2 bucket's few calls, on a Durable Object's storage. */
export class CodeBucket extends DurableObject {
  async put(key: string, bytes: Uint8Array): Promise<void> {
    await this.ctx.storage.put(key, bytes);
  }

  async get(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
    return (await this.ctx.storage.get<Uint8Array<ArrayBuffer>>(key)) ?? null;
  }

  async list(prefix: string): Promise<string[]> {
    return [...(await this.ctx.storage.list({ prefix })).keys()];
  }

  async delete(keys: string[]): Promise<void> {
    await this.ctx.storage.delete(keys);
  }
}

const storeOf = (env: Env): BackupStore =>
  env.SF_TEST_BUCKET.get(env.SF_TEST_BUCKET.idFromName("code"));

export class AppHostObject extends PlatformAppHost {
  protected override codeStore(): BackupStore | null {
    return storeOf(this.env as Env);
  }
}

export class OrgHostObject extends PlatformOrgHost {
  protected override codeStore(): BackupStore | null {
    return storeOf(this.env as Env);
  }
}

/** The scripts the stand-in namespace was asked for, in order (`/__test/scripts`). */
const scripts: string[] = [];
/** The mails the platform sent through Email Service (`/__test/sent`). */
const sent: unknown[] = [];
const email = {
  async send(message: unknown) {
    sent.push(message);
    return { messageId: `m${sent.length}` };
  },
} as unknown as SendEmail;

type Context = ExecutionContext & {
  exports: { HostCapability(o: { props: CapabilityProps }): unknown };
};

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    const org = (handle: string) => env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(handle));
    if (url.pathname === "/__test/scripts") return Response.json(scripts.splice(0));
    if (url.pathname === "/__test/sent") return Response.json(sent.splice(0));
    if (url.pathname === "/__test/kept") return Response.json(await storeOf(env).list("code/"));
    if (url.pathname === "/__test/install") {
      const { files } = (await request.json()) as { files: Record<string, string> };
      const bytes = Object.fromEntries(
        Object.entries(files).map(([path, b64]) => [
          path,
          Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
        ]),
      );
      return Response.json(await org(url.searchParams.get("org") ?? "").install(bytes));
    }
    if (url.pathname === "/__test/org") {
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      const target = org(url.searchParams.get("org") ?? "") as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      return Response.json({ result: (await target[method]?.(...args)) ?? null });
    }

    let platform: Env = { ...env, SF_EMAIL: email };
    const loader = env.SF_LOADER;
    if (request.headers.get("x-test-mode") === "namespace" && loader !== undefined) {
      // A dispatch namespace whose script `sf-<digest>` is the kept code of that digest.
      const store = storeOf(env);
      const keptBy = new Map<string, string>();
      for (const key of await store.list("code/")) {
        const digest = `sha256:${key.slice("code/".length, -".json".length)}`;
        keptBy.set(scriptName(digest), digest);
      }
      platform = {
        ...platform,
        SF_APP_CODE: "namespace",
        SF_APP_NAMESPACE: {
          get(script, args) {
            scripts.push(script);
            const digest = keptBy.get(script) ?? "";
            return loader
              .get(`script@${script}`, async () => ({
                compatibilityDate: "2026-12-01",
                ...(await readCode(store, digest)),
                globalOutbound: null,
              }))
              .getEntrypoint(undefined, args);
          },
        },
      };
    }
    // The control plane and the accounts are tested apart: here every Organization answers.
    const {
      control: _control,
      accounts: _accounts,
      ...door
    } = platformDoor(platform, ctx, storeOf(env));
    const address = request.headers.get("x-test-url") ?? request.url;
    return frontDoor(new Request(address, request), door);
  },
};
