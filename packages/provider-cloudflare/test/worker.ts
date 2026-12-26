/**
 * The platform worker of the tests: the hosts of provider-cloudflare, and a small HTTP door the
 * conformance suite drives from Node (open a host on a header, call it, read its audit).
 */
import type { RecordingHeader } from "@stackforge/contracts/host-api";

import {
  recordedBridge,
  recordedDatabase,
  recordedOutside,
  type HostDeps,
  type Outside,
} from "@stackforge/host-core";

import {
  AppHostObject as BaseAppHost,
  configFromHeader,
  type AppCode,
  type AppHostConfig,
  type HostBindings,
  type TicketActor,
} from "../src/hosts.ts";

export { DatabaseObject, HostCapability } from "../src/hosts.ts";

/** What surrounds the host in a test: a recording's outside world and apps, and `authorize`. */
interface StandIns {
  outside: RecordingHeader["outside"];
  providers: RecordingHeader["providers"];
  publishes?: RecordingHeader["publishes"];
  /** By instance key, what the app's authorize action answers; `"fails"`: it breaks. */
  authorize: Record<string, boolean | "fails">;
}

export class AppHostObject extends BaseAppHost {
  surround(standIns: StandIns): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO sf_config (k, v) VALUES ('stand_ins', ?)",
      JSON.stringify(standIns),
    );
  }

  #standIns(): StandIns {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT v FROM sf_config WHERE k = 'stand_ins'").raw(),
    )[0];
    return row === undefined
      ? { outside: {}, providers: {}, authorize: {} }
      : (JSON.parse(String(row[0])) as StandIns);
  }

  protected override outside(): Outside {
    return recordedOutside(this.#standIns().outside);
  }

  protected override database(): HostDeps["database"] {
    return recordedDatabase;
  }

  protected override bridges(): Pick<HostDeps, "bridge" | "publish"> {
    const { providers, publishes = {} } = this.#standIns();
    return {
      bridge: recordedBridge(providers),
      publish: ({ name }) => publishes[name] ?? 0,
    };
  }

  protected override appCode(): AppCode {
    return {
      entrypoint: () => ({
        fetch: async (request) => {
          const { key } = (await request.json()) as { key: string | null };
          const answer = this.#standIns().authorize[key ?? ""] ?? false;
          return answer === "fails"
            ? new Response("The app broke.", { status: 500 })
            : Response.json({ ok: true, result: { allow: answer } });
        },
      }),
    };
  }
}

interface Exports {
  HostCapability(options: { props: { host: string; ticket?: string } }): {
    call(input: unknown): Promise<unknown>;
  };
}

export default {
  async fetch(
    request: Request,
    env: Omit<HostBindings, "SF_APP_HOST"> & { SF_APP_HOST: DurableObjectNamespace<AppHostObject> },
    ctx: ExecutionContext & { exports: Exports },
  ): Promise<Response> {
    // A page's realtime socket, as the front door hands it to the App Host (`?name=&person=`).
    if (request.headers.get("upgrade") === "websocket") {
      const url = new URL(request.url);
      const stub = env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(url.searchParams.get("name")!));
      return stub.fetch(
        new Request("https://app-host.internal/_sf/realtime", {
          headers: {
            upgrade: "websocket",
            "x-stackforge-realtime": url.searchParams.get("person") ?? "",
          },
        }),
      );
    }
    if (request.method !== "POST") return new Response(null, { status: 204 });
    const body = (await request.json()) as {
      name?: string;
      header?: RecordingHeader;
      realtime?: AppHostConfig["realtime"];
      authorize?: StandIns["authorize"];
      call?: unknown;
      ticket?: string;
      actor?: TicketActor;
    };
    const host = (name: string) => env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(name));
    const path = new URL(request.url).pathname;
    if (path === "/open") {
      const name = crypto.randomUUID();
      await host(name).surround({
        outside: body.header!.outside ?? {},
        providers: body.header!.providers ?? {},
        publishes: body.header!.publishes ?? {},
        authorize: body.authorize ?? {},
      });
      await host(name).configure({
        ...configFromHeader(body.header!),
        name,
        ...(body.realtime ? { realtime: body.realtime } : {}),
      });
      return Response.json({ name });
    }
    if (path === "/call") return Response.json(await host(body.name!).call(body.call));
    if (path === "/issue")
      return Response.json(await host(body.name!).issueRequestTicket(body.actor!, "r1"));
    if (path === "/audit") return Response.json(await host(body.name!).audit());
    if (path === "/capability") {
      const props = { host: body.name!, ...(body.ticket ? { ticket: body.ticket } : {}) };
      return Response.json(await ctx.exports.HostCapability({ props }).call(body.call));
    }
    return new Response("not found", { status: 404 });
  },
};
