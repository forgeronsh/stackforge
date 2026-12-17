/**
 * The platform worker of the app tests: the hosts, and a door that runs the bundled app (`APP`,
 * its modules as JSON) through a Worker Loader with the capability of each request. The App
 * Host reaches the same code for its timers and crons.
 */
import type { RecordingHeader } from "@stackforge/contracts/host-api";
import type { CronJob } from "@stackforge/host-core";

import { dispatch, loadedCode } from "../src/dispatch.ts";
import {
  AppHostObject as BaseAppHost,
  configFromHeader,
  type AppCode,
  type CapabilityProps,
  type HostBindings,
} from "../src/hosts.ts";

export { DatabaseObject, HostCapability } from "../src/hosts.ts";

interface Env extends HostBindings {
  APP: string;
  LOADER: Parameters<typeof loadedCode>[0];
}

const codeOf = (env: Env): AppCode =>
  loadedCode(env.LOADER, "app@test", async () => JSON.parse(env.APP));

export class AppHostObject extends BaseAppHost {
  protected override appCode(): AppCode {
    return codeOf(this.env as Env);
  }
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
      const body = (await request.json()) as RecordingHeader & { crons?: CronJob[] };
      await host.configure({ ...configFromHeader(body), name: hostName, crons: body.crons });
      return Response.json({ ok: true });
    }
    if (url.pathname === "/__test/wake") return Response.json(await host.wake());
    if (url.pathname === "/__test/audit") return Response.json(await host.audit());
    const started = performance.now();
    const response = await dispatch({
      request,
      host,
      hostName,
      capability: (props) => ctx.exports.HostCapability({ props }),
      code: codeOf(env),
      actor: { kind: "user", id: "ada", levels: ["read", "write"] },
    });
    const headers = new Headers(response.headers);
    headers.set("x-sf-ms", (performance.now() - started).toFixed(1));
    return new Response(response.body, { status: response.status, headers });
  },
};
