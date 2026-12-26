/**
 * The deployed platform worker (src/platform.ts) for the tests, with four stand-ins workerd has
 * no binding for: the files of the apps are in memory, the code bucket is a Durable Object's storage, Email Service keeps what it is
 * given, and a request that says `x-test-mode: namespace` gets a dispatch namespace whose scripts
 * are the same kept code. The
 * hosts and the door are the platform's own.
 */
import { DurableObject } from "cloudflare:workers";

import type { BackupStore } from "../src/backup.ts";
import { readCode, scriptName } from "../src/code.ts";
import { mainPlace } from "../src/address.ts";
import { frontDoor, type Door } from "../src/door.ts";
import { onMail, onMailEvents } from "../src/mail-door.ts";
import type { MailEvent } from "../src/mail-provider.ts";
import type { CapabilityProps } from "../src/hosts.ts";
import {
  AppHostObject as PlatformAppHost,
  OrgHostObject as PlatformOrgHost,
  platformDoor,
  type PlatformBindings,
} from "../src/platform.ts";
import { fakeBucket } from "./fake-bucket.ts";

export { AppLogTail, ControlObject, DatabaseObject, HostCapability } from "../src/platform.ts";

interface Env extends PlatformBindings {
  SF_TEST_BUCKET: DurableObjectNamespace<CodeBucket>;
}

/** Rows of a Durable Object's SQLite hold 2 MB at most; R2 has no such limit. */
const CHUNK = 1024 * 1024;

/** An R2 bucket's few calls, on a Durable Object's storage, in chunks like R2's own big objects. */
export class CodeBucket extends DurableObject {
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const parts = Math.max(1, Math.ceil(bytes.byteLength / CHUNK));
    for (let i = 0; i < parts; i += 1)
      await this.ctx.storage.put(`${key}\0${i}`, bytes.slice(i * CHUNK, (i + 1) * CHUNK));
    await this.ctx.storage.put(key, parts);
  }

  async get(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const parts = await this.ctx.storage.get<number>(key);
    if (parts === undefined) return null;
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < parts; i += 1)
      chunks.push((await this.ctx.storage.get<Uint8Array>(`${key}\0${i}`)) ?? new Uint8Array());
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out as Uint8Array<ArrayBuffer>;
  }

  async list(prefix: string): Promise<string[]> {
    return [...(await this.ctx.storage.list({ prefix })).keys()].filter((k) => !k.includes("\0"));
  }

  async delete(keys: string[]): Promise<void> {
    for (const key of keys) {
      const parts = (await this.ctx.storage.get<number>(key)) ?? 0;
      await this.ctx.storage.delete([
        key,
        ...Array.from({ length: parts }, (_, i) => `${key}\0${i}`),
      ]);
    }
  }
}

const storeOf = (env: Env): BackupStore =>
  env.SF_TEST_BUCKET.get(env.SF_TEST_BUCKET.idFromName("code"));

/** A provider of models that says which key it was given, a word at a time. */
function fakeProvider(url: string, init: RequestInit): Response {
  const key = new Headers(init.headers).get("authorization");
  const chunk = (value: object) => new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`);
  const said = (content: string) => chunk({ choices: [{ index: 0, delta: { content } }] });
  return new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(said(`${new URL(url).host} `));
        await new Promise((resolve) => setTimeout(resolve, 300));
        controller.enqueue(said(`got ${key}`));
        controller.enqueue(
          chunk({
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 1000, completion_tokens: 100 },
          }),
        );
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The files of the apps, and the secret that signs their addresses. */
const FILES = { SF_BLOB_BUCKET: fakeBucket().bucket, SF_BACKUP_KEY: btoa("k".repeat(32)) };

/** The mails the platform sent through Email Service (`/__test/sent`). */
const sent: unknown[] = [];
const email = {
  async send(message: unknown) {
    sent.push(message);
    return { messageId: `m${sent.length}` };
  },
} as unknown as SendEmail;

export class AppHostObject extends PlatformAppHost {
  constructor(ctx: DurableObjectState, env: Env) {
    const bound: PlatformBindings = { ...env, ...FILES, SF_EMAIL: email };
    super(ctx, bound);
  }

  protected override codeStore(): BackupStore | null {
    return storeOf(this.env as Env);
  }

  protected override provider() {
    return (url: string, init: RequestInit) => Promise.resolve(fakeProvider(url, init));
  }
}

export class OrgHostObject extends PlatformOrgHost {
  /** A passkey as it was kept before the address it was made at was noted; then a new start. */
  async passkeyFromBefore(person: string): Promise<void> {
    const { sql } = this.ctx.storage;
    sql.exec(
      "INSERT INTO sf_passkey (id, person, alg, jwk, counter, created) VALUES (?, ?, -7, '{}', 0, 0)",
      `key-${person}`,
      person,
    );
    sql.exec("ALTER TABLE sf_passkey DROP COLUMN rp");
    await this.ctx.storage.sync();
    this.ctx.abort("a new start");
  }

  protected override codeStore(): BackupStore | null {
    return storeOf(this.env as Env);
  }
}

/** The scripts the stand-in namespace was asked for, in order (`/__test/scripts`). */
const scripts: string[] = [];
type Context = ExecutionContext & {
  exports: { HostCapability(o: { props: CapabilityProps }): unknown };
};

/** A mail as Email Service hands it over: what its sender's server would hear. */
async function mailed(request: Request, url: URL, domain: string | undefined, door: Door) {
  let answer = "250 accepted";
  const message = {
    from: url.searchParams.get("from") ?? "",
    to: url.searchParams.get("to") ?? "",
    raw: request.body ?? new ReadableStream<Uint8Array>(),
    setReject: (reason: string) => {
      answer = `550 ${reason}`;
    },
  };
  await onMail(message, domain, door).catch((error: Error) => {
    answer = `451 ${error.message}`;
  });
  return answer;
}

/** An event as its queue hands it over: whether it is over, or comes back. */
async function heard(body: MailEvent, door: Door) {
  let said = "";
  const message = {
    body,
    attempts: 1,
    ack: () => void (said = "ack"),
    retry: () => void (said = "retry"),
  } as unknown as Message<MailEvent>;
  await onMailEvents({ messages: [message] }, door);
  return said;
}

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
    if (url.pathname === "/__test/call") {
      // A call of an installed app to its host, as its code makes it.
      const host = env.SF_APP_HOST.get(
        env.SF_APP_HOST.idFromName(url.searchParams.get("host") ?? ""),
      );
      return Response.json(await host.call(await request.json()));
    }
    if (url.pathname === "/__test/org") {
      const { method, args } = (await request.json()) as { method: string; args: unknown[] };
      const target = org(url.searchParams.get("org") ?? "") as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      return Response.json({ result: (await target[method]?.(...args)) ?? null });
    }

    let platform: Env = { ...env, ...FILES, SF_EMAIL: email };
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
                compatibilityFlags: ["nodejs_als"],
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
    if (url.pathname === "/__test/mail" || url.pathname === "/__test/mail-events") {
      const { control } = platformDoor(platform, ctx);
      // Every Organization is listed; the labels are the real control plane's.
      const listing = () => ({
        place: async (label: string) => mainPlace(label),
        mailLabel: (code: string) => control?.().mailLabel(code),
      });
      const mails = { ...door, control: listing as unknown as NonNullable<Door["control"]> };
      return url.pathname === "/__test/mail"
        ? Response.json(await mailed(request, url, env.SF_APP_MAIL_DOMAIN, mails))
        : Response.json(await heard((await request.json()) as MailEvent, mails));
    }
    const address = request.headers.get("x-test-url") ?? request.url;
    return frontDoor(new Request(address, request), door);
  },
};
