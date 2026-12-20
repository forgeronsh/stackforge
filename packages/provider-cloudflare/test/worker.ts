/**
 * The platform worker of the tests: the hosts of provider-cloudflare, and a small HTTP door the
 * conformance suite drives from Node (open a host on a header, call it, read its audit).
 */
import type { RecordingHeader } from "@stackforge/contracts/host-api";

import {
  configFromHeader,
  type AppHostConfig,
  type HostBindings,
  type TicketActor,
} from "../src/hosts.ts";

export { AppHostObject, DatabaseObject, HostCapability } from "../src/hosts.ts";

interface Exports {
  HostCapability(options: { props: { host: string; ticket?: string } }): {
    call(input: unknown): Promise<unknown>;
  };
}

export default {
  async fetch(
    request: Request,
    env: HostBindings,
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
      call?: unknown;
      ticket?: string;
      actor?: TicketActor;
    };
    const host = (name: string) => env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(name));
    const path = new URL(request.url).pathname;
    if (path === "/open") {
      const name = crypto.randomUUID();
      await host(name).configure({
        ...configFromHeader(body.header!),
        ...(body.realtime ? { realtime: body.realtime } : {}),
      });
      return Response.json({ name });
    }
    if (path === "/call") return Response.json(await host(body.name!).call(body.call));
    if (path === "/issue")
      return Response.json({
        ticket: await host(body.name!).issueRequestTicket(body.actor!, "r1"),
      });
    if (path === "/audit") return Response.json(await host(body.name!).audit());
    if (path === "/capability") {
      const props = { host: body.name!, ...(body.ticket ? { ticket: body.ticket } : {}) };
      return Response.json(await ctx.exports.HostCapability({ props }).call(body.call));
    }
    return new Response("not found", { status: 404 });
  },
};
