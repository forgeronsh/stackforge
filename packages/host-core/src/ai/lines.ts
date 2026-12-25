import type { HostReply } from "@stackforge/contracts/host-api";

import { utf8 } from "../bytes.ts";
import type { Listener } from "./gateway.ts";

/**
 * The streaming form of a call: a JSON object per line, the events as they come, then
 * `{ "type": "reply", "reply": ... }`. Whoever stops reading stops the call.
 */
export function aiLines(
  call: (listener: Listener) => Promise<HostReply>,
): ReadableStream<Uint8Array> {
  const stop = new AbortController();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const line = (value: unknown) => {
        if (!stop.signal.aborted)
          controller.enqueue(new Uint8Array(utf8(`${JSON.stringify(value)}\n`)));
      };
      try {
        const reply = await call({ emit: line, signal: stop.signal });
        line({ type: "reply", reply });
        if (!stop.signal.aborted) controller.close();
      } catch (error) {
        if (!stop.signal.aborted) controller.error(error);
      }
    },
    cancel() {
      stop.abort();
    },
  });
}
