/**
 * The platform worker of the app tests: the hosts, and a door that runs the bundled app (`APP`,
 * its modules as JSON) through a Worker Loader with the capability of each request.
 */
import type { RecordingHeader } from "@stackforge/contracts/host-api";

import { dispatch, loadedCode } from "../src/dispatch.ts";
import { configFromHeader, type CapabilityProps, type HostBindings } from "../src/hosts.ts";

export { AppHostObject, DatabaseObject, HostCapability } from "../src/hosts.ts";

interface Env extends HostBindings {
  APP: string;
  LOADER: Parameters<typeof loadedCode>[0];
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext & { exports: { HostCapability(o: { props: CapabilityProps }): unknown } },
  ): Promise<Response> {
    const url = new URL(request.url);
    const hostName = url.searchParams.get("host") ?? "acme/hello";
    const host = env.SF_APP_HOST.get(env.SF_APP_HOST.idFromName(hostName));
    if (url.pathname === "/__test/open") {
      await host.configure(configFromHeader((await request.json()) as RecordingHeader));
      return Response.json({ ok: true });
    }
    const started = performance.now();
    const response = await dispatch({
      request,
      host,
      hostName,
      capability: (props) => ctx.exports.HostCapability({ props }),
      code: loadedCode(env.LOADER, "hello@test", async () => JSON.parse(env.APP)),
      actor: { kind: "user", id: "ada", levels: ["read", "write"] },
    });
    const headers = new Headers(response.headers);
    headers.set("x-sf-ms", (performance.now() - started).toFixed(1));
    return new Response(response.body, { status: response.status, headers });
  },
};
