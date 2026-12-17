/**
 * How the platform hands a request to an app's code (the dispatcher's last step): a ticket is
 * opened in the App Host for the person, the app gets host-api/1 as a capability bound to that
 * ticket, the request goes in with the platform's headers only, the ticket closes when the app
 * has answered.
 */
import type { Actor } from "@stackforge/host-core";

import type { AppHostObject, CapabilityProps } from "./hosts.ts";

/** The code of an app as the platform reaches it, whatever loads it. */
export interface AppCode {
  /** The app's entrypoint with these props: valid for one request. */
  entrypoint(props: { host: unknown }): { fetch(request: Request): Promise<Response> };
}

/** An app version uploaded to a Workers for Platforms namespace, one script per version. */
export function namespaceCode(
  namespace: {
    get(name: string, args?: { props?: unknown }): { fetch(request: Request): Promise<Response> };
  },
  script: string,
): AppCode {
  return { entrypoint: (props) => namespace.get(script, { props }) };
}

/** An app version loaded by a Worker Loader (Dynamic Workers): its modules by digest. */
export function loadedCode(
  loader: {
    get(
      id: string,
      code: () => Promise<{
        compatibilityDate: string;
        mainModule: string;
        modules: Record<string, string>;
        globalOutbound: null;
      }>,
    ): {
      getEntrypoint(
        name?: string,
        options?: { props?: unknown },
      ): { fetch(request: Request): Promise<Response> };
    };
  },
  id: string,
  modules: () => Promise<{ mainModule: string; modules: Record<string, string> }>,
): AppCode {
  const worker = loader.get(id, async () => ({
    compatibilityDate: "2026-12-01",
    ...(await modules()),
    // An app reaches nothing but its host: no fetch to the internet from its code.
    globalOutbound: null,
  }));
  return { entrypoint: (props) => worker.getEntrypoint(undefined, { props }) };
}

export interface Dispatch {
  request: Request;
  /** The App Host of the installed app, and its name (`<org>/<app>`). */
  host: DurableObjectStub<AppHostObject>;
  hostName: string;
  /** Makes the capability for these props (`ctx.exports.HostCapability`). */
  capability(props: CapabilityProps): unknown;
  code: AppCode;
  /** Who is asking, as the session says: the levels are the app's access levels of the person. */
  actor: Actor & { levels: string[] };
}

/** Headers only the platform may set: whatever a client sends under these names is dropped. */
const PLATFORM_HEADERS = ["x-stackforge-actor", "x-stackforge-request-id", "x-stackforge-ticket"];

export async function dispatch(d: Dispatch): Promise<Response> {
  const requestId = crypto.randomUUID();
  const ticket = `tkt_${crypto.randomUUID().replaceAll("-", "")}`;
  await d.host.openTicket(ticket, { kind: d.actor.kind, id: d.actor.id }, 300);
  try {
    const headers = new Headers(d.request.headers);
    for (const name of PLATFORM_HEADERS) headers.delete(name);
    headers.set("x-stackforge-request-id", requestId);
    headers.set(
      "x-stackforge-actor",
      JSON.stringify({ kind: d.actor.kind, id: d.actor.id, levels: d.actor.levels }),
    );
    const host = d.capability({ host: d.hostName, ticket });
    const response = await d.code.entrypoint({ host }).fetch(new Request(d.request, { headers }));
    // The app answers in full before the ticket closes: its body is read here.
    return new Response(await response.arrayBuffer(), response);
  } finally {
    await d.host.closeTicket(ticket);
  }
}
