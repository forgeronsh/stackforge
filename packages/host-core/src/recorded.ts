/**
 * What surrounds the host of a recording: the world outside and the other apps, as its header
 * describes them. The in-memory host and the tests of the cloud hosts use it, so that a
 * recording replays the same on each and never touches the network.
 */
import {
  hostError,
  type OutsideAnswer,
  type ProvidedStandIn,
  type RecordingHeader,
} from "@stackforge/contracts/host-api";
import { resolveBridge } from "@stackforge/contracts/manifest";

import { AiBook, aiGateway, type AiService } from "./ai/index.ts";
import { toBase64, utf8 } from "./bytes.ts";
import { canonicalJson } from "./canonical.ts";
import type { SqlDriver } from "./driver.ts";
import { Failure } from "./failure.ts";
import type { BridgeAnswer, BridgeCall } from "./host.ts";
import type { Outside } from "./http.ts";
import { checkStatement, type DatabaseQuery, type SqlAnswer } from "./sql/index.ts";
import type { WebhookTargets } from "./webhooks-out.ts";

/** The outside world of a recording: each address answers what the header says. */
export function recordedOutside(answers: Readonly<Record<string, OutsideAnswer>>): Outside {
  return (request) => {
    const answer = answers[request.url];
    if (answer === undefined || answer.fails !== undefined)
      return Promise.reject(
        new Failure(hostError(answer?.fails ?? "unavailable", "The address did not answer.")),
      );
    const received = canonicalJson({
      body: toBase64(request.body ?? new Uint8Array()),
      headers: request.headers,
      method: request.method,
      url: request.url,
    });
    return Promise.resolve({
      status: answer.status,
      headers: answer.headers,
      body: utf8(answer.echo ? received : answer.body),
    });
  };
}

/** The databases of a recording: each statement gives one row, which says what was received. */
export function recordedDatabase(query: DatabaseQuery): Promise<SqlAnswer> {
  checkStatement(query.engine, query.sql, query.write);
  return Promise.resolve({
    columns: ["received"],
    rows: [[canonicalJson(query)]],
    affected: 1,
    inserted: null,
  });
}

/** The other apps of a recording: found and checked as on a server, then their stand-in answers. */
export function recordedBridge(
  providers: Readonly<Record<string, Record<string, ProvidedStandIn>>>,
): (call: BridgeCall) => BridgeAnswer {
  return ({ consumed, input, person, from }) => {
    const provides = providers[consumed.app];
    const target = resolveBridge(consumed, provides);
    if (!target.ok) throw new Failure(hostError(target.kind, target.message));
    const standIn = provides?.[consumed.operation];
    if (standIn?.error !== undefined) return { error: standIn.error };
    return {
      output: standIn?.output === undefined ? { input, person: person ?? from } : standIn.output,
    };
  };
}

/**
 * The AI of a recording: its settings in a book of its own, and providers that answer each call
 * in turn with the recorded body.
 */
export function recordedAi(
  sql: SqlDriver,
  ai: NonNullable<RecordingHeader["ai"]>,
  clock: { now(): string; nextId(prefix: string): string },
): AiService {
  const keys = new Map<string, string>();
  const book = new AiBook(
    sql,
    {
      known: () => [...keys.keys()],
      open: (source) => keys.get(source),
      set: (source, key) => void keys.set(source, key),
      delete: (source) => void keys.delete(source),
    },
    { now: () => clock.now(), id: () => clock.nextId("ai"), anyAddress: true },
  );
  const answers = [...ai.answers];
  let ready: Promise<unknown> | null = null;
  const settled = () => (ready ??= book.set(ai.settings));
  return aiGateway(
    {
      models: () => settled().then(() => book.models()),
      reserve: (request) => settled().then(() => book.reserve(request)),
      settle: (id, real) => book.settle(id, real),
    },
    {
      send: () => {
        const answer = answers.shift();
        return answer === undefined
          ? Promise.reject(new Error("No provider answers."))
          : Promise.resolve(new Response(answer.body, { status: answer.status }));
      },
      sleep: () => Promise.resolve(),
    },
  );
}

/** The addresses of a recording: a 410 there stops nothing. */
export function recordedWebhooks(given: RecordingHeader["webhooks_out"]): WebhookTargets {
  const listens = (id: string, event: string) => given[id]?.events.includes(event) === true;
  return {
    listening: (event) => Object.keys(given).filter((id) => listens(id, event)),
    open: (id, event) => (listens(id, event) ? (given[id] ?? null) : null),
    tried: () => {},
  };
}
