/**
 * The agents of an Organization (host-core, agents.ts) as its Org Host holds them: WebSockets
 * that sleep with it. A call goes to one of those an agent has open, and waits for its answer.
 */
import {
  AGENT_PING,
  AGENT_PONG,
  Failure,
  readAgentAnswer,
  type AgentCall,
} from "@stackforge/host-core";
import { hostError, limits } from "@stackforge/contracts/host-api";

/** What an agent may take on top of the time of the call it makes. */
const MARGIN_MS = 5000;

interface Waiting {
  socket: WebSocket;
  answer(message: Record<string, unknown>): void;
  fail(why: string): void;
}

export class AgentSockets {
  readonly #ctx: DurableObjectState;
  readonly #waiting = new Map<string, Waiting>();

  constructor(ctx: DurableObjectState) {
    this.#ctx = ctx;
    // An agent that only says it is there does not wake its Organization.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(AGENT_PING, AGENT_PONG));
  }

  #open(name: string): WebSocket[] {
    return this.#ctx.getWebSockets(name).filter((s) => s.readyState === WebSocket.OPEN);
  }

  connected(name: string): number {
    return this.#open(name).length;
  }

  accept(name: string): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.#ctx.acceptWebSocket(server, [name]);
    return new Response(null, { status: 101, webSocket: client });
  }

  close(name: string): void {
    for (const socket of this.#open(name)) socket.close(1008, "This agent is no longer known.");
  }

  async call(name: string, call: AgentCall): Promise<object> {
    const open = this.#open(name);
    const socket = open[Math.floor(Math.random() * open.length)];
    const unavailable = (why: string) => new Failure(hostError("unavailable", why));
    if (socket === undefined) throw unavailable(`The agent \`${name}\` is not connected.`);
    const id = crypto.randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await new Promise<Record<string, unknown>>((resolve, reject) => {
        this.#waiting.set(id, {
          socket,
          answer: resolve,
          fail: (why) => reject(unavailable(why)),
        });
        timer = setTimeout(
          () => reject(new Failure(hostError("timeout", "The agent did not answer in time."))),
          limits.call_timeout_ms + MARGIN_MS,
        );
        socket.send(JSON.stringify({ id, ...call }));
      });
      return readAgentAnswer(call.op, answer);
    } finally {
      clearTimeout(timer);
      this.#waiting.delete(id);
    }
  }

  /** What an agent says is an answer to a call of its own socket, or nothing. */
  receive(socket: WebSocket, message: string | ArrayBuffer): void {
    let answer: Record<string, unknown>;
    try {
      answer = Object(JSON.parse(String(message)));
    } catch {
      return;
    }
    const waiting = this.#waiting.get(String(answer["id"]));
    if (waiting?.socket === socket) waiting.answer(answer);
  }

  gone(socket: WebSocket): void {
    for (const waiting of this.#waiting.values())
      if (waiting.socket === socket) waiting.fail("The agent left before it answered.");
  }
}
