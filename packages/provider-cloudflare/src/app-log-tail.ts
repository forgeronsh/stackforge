import { WorkerEntrypoint } from "cloudflare:workers";

import { appLogLines, type AppLogProps, type TraceItemLike } from "./app-logs.ts";

/** Re-emits the logs and exceptions of an app's code in the platform worker's logs. */
export class AppLogTail extends WorkerEntrypoint<unknown, AppLogProps> {
  async tail(events: TraceItemLike[]): Promise<void> {
    for (const line of appLogLines(this.ctx.props?.digest ?? "unknown", events)) {
      console.log(JSON.stringify(line));
    }
  }
}
