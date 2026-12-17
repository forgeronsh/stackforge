import { createInterface } from "node:readline";

import type { WorkerMessage } from "@stackforge/contracts/worker";

import type { Engine } from "./engine.ts";
import { WorkerSession, type SessionInfo } from "./session.ts";

/**
 * Serves worker/1 on stdin and stdout. stdout carries protocol lines only; whatever the app
 * prints while it loads must go to stderr (the engine redirects `console`). Resolves when the
 * shell sends `shutdown` or closes stdin.
 */
export function serveStdio(engine: Engine, info: SessionInfo): Promise<void> {
  const write = (message: WorkerMessage) => {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };
  const session = new WorkerSession(engine, info, write);
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  return new Promise((resolve) => {
    lines.on("line", (line) => {
      if (line.trim() === "") return;
      session.receive(line);
      if (session.closed) lines.close();
    });
    lines.on("close", () => {
      void session.idle().then(resolve);
    });
  });
}
