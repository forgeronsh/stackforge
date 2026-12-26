/** Runs the statements it is sent over the real sockets of workerd (`sockets.ts`). */
import { Databases, Failure, type DatabaseQuery } from "@stackforge/host-core";
import { DurableObject } from "cloudflare:workers";

import { socketTo } from "../src/sockets.ts";

export class SqlObject extends DurableObject {
  readonly #databases = new Databases(socketTo, 10_000);

  override async fetch(request: Request): Promise<Response> {
    if (request.method === "HEAD") return new Response(null);
    try {
      return Response.json(await this.#databases.query(await request.json<DatabaseQuery>()));
    } catch (error) {
      if (Failure.is(error)) return Response.json(error.error, { status: 400 });
      throw error;
    }
  }
}

export default {
  fetch: (request: Request, env: { SQL: DurableObjectNamespace<SqlObject> }) =>
    env.SQL.get(env.SQL.idFromName("sql")).fetch(request),
};
