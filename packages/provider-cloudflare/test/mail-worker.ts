/**
 * An App Host whose platform sends the apps' mails, for the tests: Cloudflare's Email Service is
 * a stand-in that answers what the test says, and the test moves the time of the queue.
 */
import { AppHostObject as BaseAppHost, configFromHeader } from "../src/hosts.ts";
import type { HostBindings } from "../src/hosts.ts";
import type { OrgHostObject } from "../src/org.ts";
import type { MailNews } from "@stackforge/host-core";
import { emailServiceMailer, type AppMailer } from "../src/mail-queue.ts";

export { DatabaseObject } from "../src/hosts.ts";
export { OrgHostObject } from "../src/org.ts";

/** The messages the service took, and what it answers to the next ones (null: it takes them). */
const taken: unknown[] = [];
let failure: { code?: string; type?: "TypeError" } | null = null;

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

export class AppHostObject extends BaseAppHost {
  protected override mailer({ org, app }: { org: string; app: string }): AppMailer {
    return emailServiceMailer(email, "apps.forgeron.test", org, app);
  }

  /** Lets `ms` pass for the queue, then what the alarm would do. */
  async pass(ms: number): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE sf_mail_queue SET due = due - ?, created = created - ?",
      ms,
      ms,
    );
    this.ctx.storage.sql.exec("UPDATE sf_rate SET until = until - ?", ms);
    await this.wake();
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
        return Response.json(JSON.stringify(kept).includes("sf_mail_queue"));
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
