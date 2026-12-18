/**
 * How the platform hands a request to an app's code (the dispatcher's last step): the App Host
 * signs a ticket for the person (C9, `sft1`, a few minutes), the app gets host-api/1 as a
 * capability bound to that ticket, and the request goes in with the platform's headers only.
 */
import type { AppCode, AppHostObject, CapabilityProps } from "./hosts.ts";
import type { ResolvedPerson } from "./org.ts";

export interface Dispatch {
  request: Request;
  /** The App Host of the installed app, and its name (`<org>/<app>`). */
  host: DurableObjectStub<AppHostObject>;
  hostName: string;
  /** Makes the capability for these props (`ctx.exports.HostCapability`). */
  capability(props: CapabilityProps): unknown;
  code: AppCode;
  /** Who is asking, as the Org Host resolved their session for this app. */
  person: ResolvedPerson;
}

/** Headers only the platform may set: whatever a client sends under these names is dropped. */
const PLATFORM_HEADERS = ["x-stackforge-actor", "x-stackforge-request-id", "x-stackforge-ticket"];

export async function dispatch(d: Dispatch): Promise<Response> {
  const requestId = crypto.randomUUID();
  const p = d.person;
  let ticket: string;
  try {
    ticket = await d.host.issueRequestTicket(
      { kind: "user", person: p.id, session: p.session, access: p.levels, assurance: p.assurance },
      requestId,
    );
  } catch {
    // The app is not installed on this host (yet, or any more).
    return Response.json(
      { ok: false, error: { code: "UNAVAILABLE", message: "This app is not available." } },
      { status: 503 },
    );
  }
  const headers = new Headers(d.request.headers);
  for (const name of PLATFORM_HEADERS) headers.delete(name);
  headers.set("x-stackforge-request-id", requestId);
  headers.set("x-stackforge-actor", JSON.stringify({ kind: "user", id: p.id, levels: p.levels }));
  const host = d.capability({ host: d.hostName, ticket });
  return d.code.entrypoint({ host }).fetch(new Request(d.request, { headers }));
}
