/**
 * An App Host whose platform sends the apps' mails, for the tests: Cloudflare's Email Service is
 * a stand-in that answers what the test says, and the test moves the time of the queue.
 */
import { AppHostObject as BaseAppHost, configFromHeader } from "../src/hosts.ts";
import type { HostBindings } from "../src/hosts.ts";
import { OrgHostObject as BaseOrgHost } from "../src/org.ts";
import type { ChatAnswer, MailNews, SmsAccount, SmsRequest } from "@stackforge/host-core";
import { chatSecret, type ChatPost } from "../src/chat-queue.ts";
import type { SmsAsk } from "../src/sms-queue.ts";
import { emailServiceMailer, type AppMailer } from "../src/mail-queue.ts";

export { DatabaseObject } from "../src/hosts.ts";

/** The messages the service took, and what it answers to the next ones (null: it takes them). */
const taken: unknown[] = [];
let failure: { code?: string; type?: "TypeError" } | null = null;

/** What was posted in the chat tools, and what they answer to the next ones, the last one kept. */
const posted: { address: string; body: unknown }[] = [];
let answers: ChatAnswer[] = [{ posted: true }];

const email = {
  async send(message: { attachments?: { content: Uint8Array }[] }) {
    if (failure?.type === "TypeError") throw new TypeError("Unreadable message.");
    if (failure !== null) throw Object.assign(new Error("Not sent."), failure);
    taken.push({
      ...message,
      ...(message.attachments === undefined
        ? {}
        : {
            attachments: message.attachments.map((f) => ({
              ...f,
              content: { bytes: f.content.byteLength, last: f.content.at(-1) },
            })),
          }),
    });
    return { messageId: `m${taken.length}` };
  },
} as unknown as SendEmail;

/** What the provider of text messages was asked, and what it answers next, the last one kept. */
const asked: SmsRequest[] = [];
let says: ({ status: number; body: string } | null)[] = [];
const provider: SmsAsk = async (request) => {
  asked.push(request);
  return (says.length > 1 ? says.shift() : says[0]) ?? null;
};

/** An Organization whose Vault holds the addresses the test gives, by channel. */
export class OrgHostObject extends BaseOrgHost {
  readonly #addresses = new Map<string, string>();

  connectTo(channel: string, address: string): void {
    this.#addresses.set(chatSecret(channel), address);
  }

  override async secretValue(_app: string, name: string): Promise<string | undefined> {
    return this.#addresses.get(name);
  }

  override async setSecret(_app: string, _person: string, name: string, value: string) {
    this.#addresses.set(name, value);
    return 0;
  }

  protected override smsAsk(): SmsAsk {
    return provider;
  }
}

export class AppHostObject extends BaseAppHost {
  protected override mailer({ org, app }: { org: string; app: string }): AppMailer {
    return emailServiceMailer(email, "apps.forgeron.test", org, app);
  }

  protected override chatPost(): ChatPost {
    return async (address, body) => {
      posted.push({ address, body });
      return (answers.length > 1 ? answers.shift() : answers[0]) ?? { posted: true };
    };
  }

  protected override smsAsk(): SmsAsk {
    return provider;
  }

  async texts() {
    const kept = this.ctx.storage.sql.exec("SELECT message FROM sf_sms_queue").toArray();
    return {
      ...this.smsLog(10),
      kept: kept.filter((row) => row["message"] !== null).length,
      alarm: await this.ctx.storage.getAlarm(),
    };
  }

  /** Lets `ms` pass for the queue, then what the alarm would do. */
  async pass(ms: number): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE sf_mail_queue SET due = due - ?, created = created - ?",
      ms,
      ms,
    );
    this.ctx.storage.sql.exec("UPDATE sf_chat_queue SET due = due - ?", ms);
    this.ctx.storage.sql.exec("UPDATE sf_chat_hold SET until = until - ?", ms);
    this.ctx.storage.sql.exec("UPDATE sf_sms_queue SET due = due - ?", ms);
    this.ctx.storage.sql.exec("UPDATE sf_rate SET until = until - ?", ms);
    await this.wake();
  }

  async chats() {
    const kept = this.ctx.storage.sql.exec("SELECT message FROM sf_chat_queue").toArray();
    return {
      log: this.chatLog(10).toReversed(),
      kept: kept.filter((row) => row["message"] !== null).length,
      alarm: await this.ctx.storage.getAlarm(),
    };
  }

  async queue() {
    const { sql } = this.ctx.storage;
    return {
      rows: sql
        .exec("SELECT state, attempts, reason FROM sf_mail_queue ORDER BY created")
        .toArray(),
      parts: Number(sql.exec("SELECT count(*) AS n FROM sf_mail_part").one()["n"]),
      alarm: await this.ctx.storage.getAlarm(),
    };
  }
}

export default {
  async fetch(
    request: Request,
    env: Omit<HostBindings, "SF_APP_HOST" | "SF_ORG_HOST"> & {
      SF_APP_HOST: DurableObjectNamespace<AppHostObject>;
      SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
    },
  ): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 204 });
    const url = new URL(request.url);
    const name = url.searchParams.get("host") ?? "";
    const body = (await request.json()) as never;
    const host = env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(name));
    switch (url.pathname) {
      case "/open":
        return Response.json(await host.configure({ ...configFromHeader(body), name }));
      case "/call":
        return Response.json(await host.call(body));
      case "/service":
        failure = body;
        return Response.json(taken.splice(0));
      case "/pass":
        await host.pass(Number(body));
        return Response.json(null);
      case "/queue":
        return Response.json(await host.queue());
      case "/tools":
        answers = body;
        return Response.json(posted.splice(0));
      case "/connect": {
        const { channel, address } = body as { channel: string; address: string };
        const org = env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(name.split("/")[0]!));
        await org.connectTo(channel, address);
        return Response.json(null);
      }
      case "/chats":
        return Response.json(await host.chats());
      case "/try":
        return Response.json(await host.testChat(String(body)));
      case "/texts":
        return Response.json(await host.texts());
      case "/provider":
        says = body;
        return Response.json(asked.splice(0));
      case "/sms": {
        const { account, prefixes, limit } = body as {
          account: SmsAccount;
          prefixes: string[];
          limit: number;
        };
        const org = env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(name.split("/")[0]!));
        await org.connectSms(account, prefixes, "@ada");
        return Response.json(await org.setSmsLimit(null, limit));
      }
      case "/phone": {
        const [person, ...given] = body as string[];
        const org = env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(name.split("/")[0]!));
        const [what, value = ""] = given;
        if (what === "add")
          return Response.json(await org.addPerson({ email: "lea@moreau.fr", name: "Lea" }));
        if (what === "give") return Response.json(await org.givePhone(person!, value));
        if (what === "prove") return Response.json(await org.provePhone(person!, value));
        if (what === "forget") await org.forgetPhone(person!);
        return Response.json(await org.phoneShown(person!));
      }
      case "/news": {
        const { id, ...news } = body as { id: string } & MailNews;
        await host.mailNews(id, news);
        return Response.json(null);
      }
      case "/unblock": {
        const org = env.SF_ORG_HOST.get(env.SF_ORG_HOST.idFromName(name.split("/")[0]!));
        return Response.json([
          await org.blockedAddresses("", 10),
          await org.unblockMail(String(body)),
        ]);
      }
      case "/backup": {
        const kept = await host.exportData();
        await host.importData(kept as never);
        return Response.json(/sf_(mail|chat|sms)_queue/.test(JSON.stringify(kept)));
      }
      case "/pause": {
        const { paused, mails } = body as {
          paused: { since: string; message: string } | null;
          mails: "send" | "hold";
        };
        await host.pause(paused, mails);
        return Response.json(null);
      }
      case "/settle":
        return Response.json(await host.settleHeldMails(body as "send" | "drop"));
      default:
        return new Response("not found", { status: 404 });
    }
  },
};
