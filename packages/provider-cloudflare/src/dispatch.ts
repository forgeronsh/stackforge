/**
 * How the platform hands a request to an app's code (the dispatcher's last step): the App Host
 * signs a ticket for the person (C9, `sft1`, a few minutes), the app gets host-api/1 as a
 * capability bound to that ticket, and the request goes in with the platform's headers only.
 */
import { runOfPath, type RunEnd, type RunStart } from "@stackforge/host-core";

import { actorHeader, instanceHeader } from "./actor.ts";
import type { AppCode, AppHostObject, BridgeTarget, CallingApp, CapabilityProps } from "./hosts.ts";
import { euStub } from "./jurisdiction.ts";
import type { ResolvedPerson } from "./org.ts";

export interface Dispatch {
  request: Request;
  /** The App Host of the installed app, and its name (`<org>/<app>`). */
  host: DurableObjectStub<AppHostObject>;
  hostName: string;
  /** The address label of the instance it is installed in (`Place`). */
  address: string;
  /** Makes the capability for these props (`ctx.exports.HostCapability`). */
  capability(props: CapabilityProps): unknown;
  /** The app's code; read while the ticket is signed, since the two are independent. */
  code: AppCode | Promise<AppCode>;
  /** Who is asking: a person, as the Org Host resolved their session for this app, or an app. */
  person: ResolvedPerson | CallingApp;
  /** How many apps led each other to this request. */
  hops?: number;
  /** Reads the session again, for an answer that is still being sent; null once it ended. */
  again?(): Promise<ResolvedPerson | null>;
  /** How often it is read again, in ms: before the ticket ends. */
  againEvery?: number;
  /** Keeps the platform running once the answer left (`ctx.waitUntil`). */
  later(work: Promise<unknown>): void;
  /** What runs, when the path does not say it (a bridge). */
  run?: Pick<RunStart, "kind" | "name">;
}

/** When a caller of a paused app may try again: a pause lasts until somebody acts. */
export const PAUSED_RETRY_SECONDS = 3600;

/** The ticket of a request lives five minutes: the session is read again a minute before. */
const AGAIN_EVERY_MS = 240_000;

/**
 * An answer that may outlive its ticket (a stream of a route): while it is being sent, the
 * person's session and levels are read again and the ticket extended. It stops when they signed
 * out or lost a level they had when they asked, or when the app is paused.
 */
function lasting(response: Response, d: Dispatch, requestId: string): Response {
  const { again } = d;
  if (again === undefined || response.body === null || response.headers.has("content-length"))
    return response;
  const { readable, writable } = new IdentityTransformStream();
  const stop = new AbortController();
  const timer = setInterval(() => {
    d.later(
      again()
        .then(async (person) => {
          const { person: asked } = d;
          const same =
            asked.kind === "user" && person?.id === asked.id && person.session === asked.session;
          const kept = same && d.person.levels.every((level) => person.levels.includes(level));
          if (!kept) stop.abort(new Error("The session of this request ended."));
          else if (!(await d.host.extendTicket(requestId)))
            stop.abort(new Error("The app was paused."));
        })
        // The hosts did not answer: the ticket ends by itself, unless the next read succeeds.
        .catch(() => undefined),
    );
  }, d.againEvery ?? AGAIN_EVERY_MS);
  d.later(
    response.body
      .pipeTo(writable, { signal: stop.signal })
      // The reader left, or the app's code failed: the log of the run says it.
      .catch(() => undefined)
      .finally(() => clearInterval(timer)),
  );
  return new Response(readable, response);
}

/** Headers only the platform may set: whatever a client sends under these names is dropped. */
const PLATFORM_HEADERS = [
  "x-stackforge-actor",
  "x-stackforge-instance",
  "x-stackforge-request-id",
  "x-stackforge-ticket",
];

/** What a call to a paused app hears: to come back later, and why. */
export const pausedAnswer = (message: string): Response =>
  Response.json(
    { ok: false, error: { code: "UNAVAILABLE", message } },
    {
      status: 503,
      headers: { "retry-after": String(PAUSED_RETRY_SECONDS), "cache-control": "no-store" },
    },
  );

export async function dispatch(d: Dispatch): Promise<Response> {
  const requestId = crypto.randomUUID();
  const p = d.person;
  const path = new URL(d.request.url).pathname;
  const run: RunStart = {
    ...(d.run ?? runOfPath(path)),
    id: requestId,
    path: path.slice(0, 512),
    ...(p.kind === "user" ? { person: p.id } : {}),
  };
  let issued: Awaited<ReturnType<AppHostObject["issueRequestTicket"]>>;
  let code: AppCode;
  try {
    [issued, code] = await Promise.all([
      d.host.issueRequestTicket(
        p.kind === "app"
          ? { kind: "app", app: p.id }
          : {
              kind: "user",
              person: p.id,
              session: p.session,
              access: p.levels,
              assurance: p.assurance,
            },
        requestId,
        run,
        d.hops,
      ),
      d.code,
    ]);
  } catch (error) {
    // The app is not installed on this host (yet, or any more), or the host failed: say which.
    console.error(
      JSON.stringify({
        source: "platform",
        event: "dispatch.unavailable",
        host: d.hostName,
        requestId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return Response.json(
      { ok: false, error: { code: "UNAVAILABLE", message: "This app is not available." } },
      { status: 503 },
    );
  }
  if (typeof issued !== "string") {
    const { kind, message, retry_after: wait = 1 } = issued.refused;
    if (kind === "unavailable") return pausedAnswer(message);
    console.warn(
      JSON.stringify({ source: "platform", event: "app.limited", host: d.hostName, requestId }),
    );
    return Response.json(
      { ok: false, error: { code: "RATE_LIMITED", message, retryAfter: wait } },
      { status: 429, headers: { "retry-after": String(wait) } },
    );
  }
  const ticket = issued;
  const headers = new Headers(d.request.headers);
  for (const name of PLATFORM_HEADERS) headers.delete(name);
  headers.set("x-stackforge-request-id", requestId);
  headers.set("x-stackforge-actor", p.kind === "app" ? JSON.stringify(p) : actorHeader(p));
  for (const [name, value] of Object.entries(instanceHeader(d.address))) headers.set(name, value);
  const host = d.capability({ host: d.hostName, ticket });
  const started = Date.now();
  let response: Response;
  let failure: string | undefined;
  let error: RunEnd["error"];
  try {
    response = await code.entrypoint({ host }).fetch(new Request(d.request, { headers }));
  } catch (thrown) {
    // The app's code did not load, ran out of memory or time, or threw past its own handler.
    failure = thrown instanceof Error ? thrown.message : String(thrown);
    error = { type: "AppStopped", message: failure.slice(0, 8000) };
    response = Response.json(
      {
        ok: false,
        error: { code: "APP_FAILED", message: "This app stopped on this request.", requestId },
      },
      { status: 502, headers: { "x-stackforge-request-id": requestId } },
    );
  }
  const ms = Date.now() - started;
  // The app's own log of this run: told to its host once the answer left.
  d.later(
    d.host
      .endRun(run, { status: response.status, ...(error === undefined ? {} : { error }) }, ms)
      .catch(() => undefined),
  );
  // Method, path and status only: a query string, a cookie or a body can hold personal data.
  console[failure === undefined ? "log" : "error"](
    JSON.stringify({
      source: "platform",
      event: failure === undefined ? "app.request" : "app.failed",
      host: d.hostName,
      requestId,
      method: d.request.method,
      path,
      status: response.status,
      ms,
      ...(failure === undefined ? {} : { error: failure }),
    }),
  );
  return failure === undefined && run.kind === "request"
    ? lasting(response, d, requestId)
    : response;
}

/**
 * A bridge call's request to the provider app (Bridges v1), from an App Host: the provider's own
 * host signs the ticket of the person or of the calling app, and its code runs with the capability bound to it.
 */
export function bridgeDispatch(
  target: BridgeTarget,
  request: Request,
  env: { SF_APP_HOST: DurableObjectNamespace<AppHostObject> },
  exports: { HostCapability(o: { props: CapabilityProps }): unknown },
  code: AppCode,
  later: Dispatch["later"],
): Promise<Response> {
  return dispatch({
    request,
    host: euStub(env.SF_APP_HOST, target.host),
    hostName: target.host,
    address: target.address,
    capability: (props) => exports.HostCapability({ props }),
    code,
    person: target.person,
    hops: target.hops,
    later,
    run: { kind: "bridge", name: target.action },
  });
}
