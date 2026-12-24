/**
 * The Organization's AI: who serves its models, what may be spent and what was. Kept in the
 * SQLite of its server, one per instance. `crates/sf-ai/src/book.rs` holds the same rules
 * for the Rust host.
 *
 * A call is counted at its highest cost before it leaves, then at its real one: two calls at the
 * same time cannot pass a budget together, and one lost with the server stays counted.
 */
import {
  AI_PRICES,
  AiSettingsPatch,
  hostError,
  type AiApi,
  type AiGenerateArgs,
  type AiLimit,
  type AiModelInfo,
  type AiPrice,
  type AiSettings,
  type AiUsageReport,
} from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { byteLength } from "../bytes.ts";
import { Failure } from "../database.ts";
import { scalar, type SqlDriver } from "../driver.ts";
import { refusedAddress } from "../http.ts";
import type { Tokens } from "./reader.ts";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sf_ai_setting (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sf_ai_spent (month TEXT NOT NULL, app TEXT NOT NULL,
    person TEXT NOT NULL, model TEXT NOT NULL, calls INTEGER NOT NULL, input INTEGER NOT NULL,
    output INTEGER NOT NULL, cached INTEGER NOT NULL, cost INTEGER NOT NULL,
    PRIMARY KEY (month, app, person, model))`,
  // A call on its way: what was counted for it, to take back once its real cost is known.
  `CREATE TABLE IF NOT EXISTS sf_ai_call (id TEXT PRIMARY KEY, month TEXT NOT NULL,
    app TEXT NOT NULL, person TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL,
    output INTEGER NOT NULL, cost INTEGER NOT NULL)`,
];
/** The tables of the book, for who backs up the server's database. */
export const AI_TABLES = ["sf_ai_setting", "sf_ai_spent", "sf_ai_call"] as const;

type Settings = Required<z.output<typeof AiSettingsPatch>>;
const EMPTY: Settings = {
  enabled: false,
  sources: [],
  models: [],
  budgets: {},
  europe_only: false,
};

/** The keys of the sources, sealed by whoever keeps them. */
export interface AiKeys {
  /** The sources that have one. */
  known(): string[];
  open(source: string): Promise<string | undefined> | string | undefined;
  set(source: string, key: string): Promise<void> | void;
  delete(source: string): void;
}

/** Who asks for what, as the book needs it. */
export interface AiRequest {
  app: string;
  /** Null: a job. */
  person: string | null;
  model: string;
  /** At most: an estimate of what is sent. */
  input: number;
  /** At most: `max_output`. */
  output: number;
}

/** A call that may leave, already counted. */
export interface AiReservation {
  id: string;
  source: { id: string; api: AiApi; url: string | null };
  key: string | null;
  /** The provider's own name of the model. */
  model: string;
  price: AiPrice | null;
}

const refuse = (...args: Parameters<typeof hostError>): never => {
  throw new Failure(hostError(...args));
};

/** The most a call can send, in tokens: text by its length, a file by a flat share. */
export function estimateInput(args: AiGenerateArgs): number {
  let files = 0;
  const messages = args.messages.map((message) => ({
    ...message,
    content: message.content.map((part) => {
      if (part.type !== "file") return part;
      files += 3000 + Math.ceil(part.data.length / 100);
      return { ...part, data: "" };
    }),
  }));
  const said = JSON.stringify({ messages, output: args.output, tools: args.tools });
  return Math.ceil(byteLength(said) / 3) + files;
}

/** What tokens cost, in millionths of a US dollar, rounded up. */
export function costOf(price: AiPrice, tokens: Omit<Tokens, "written"> & { written?: number }) {
  const rate = price.above !== undefined && tokens.input > price.above.tokens ? price.above : price;
  const written = tokens.written ?? 0;
  const fresh = Math.max(tokens.input - tokens.cached - written, 0);
  return Math.ceil(
    (fresh * rate.input +
      tokens.cached * rate.cached +
      written * (rate.cache_write ?? rate.input) +
      tokens.output * rate.output) /
      1_000_000,
  );
}

/** The most a call can cost: its input could all be written to the cache. */
const highest = (price: AiPrice, input: number, output: number) =>
  Math.max(
    costOf(price, { input, output, cached: 0 }),
    costOf(price, { input, output, cached: 0, written: input }),
  );

const FREE: AiPrice = { input: 0, output: 0, cached: 0 };

/** The price in use: the Organization's own, or the known one of a provider's own address. */
function priceOf(settings: Settings, model: Settings["models"][number]): AiPrice | null {
  if (model.price !== null) return model.price;
  const source = settings.sources.find((s) => s.id === model.source);
  if (source?.api === "simulated") return FREE;
  if (source === undefined || source.url !== null) return null;
  return AI_PRICES[source.api]?.[model.model] ?? null;
}

export class AiBook {
  readonly #sql: SqlDriver;
  readonly #keys: AiKeys;
  readonly #options: { now(): string; id(): string; anyAddress: boolean };

  /** `anyAddress`: a source may be on this machine or on its network (never in a shared cloud). */
  constructor(
    sql: SqlDriver,
    keys: AiKeys,
    options: { now(): string; id(): string; anyAddress: boolean },
  ) {
    this.#sql = sql;
    this.#keys = keys;
    this.#options = options;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  #settings(): Settings {
    const text = scalar(this.#sql.exec("SELECT value FROM sf_ai_setting WHERE name = 'settings'"));
    return text === null ? EMPTY : { ...EMPTY, ...(JSON.parse(String(text)) as Settings) };
  }

  /** `admin.ai.get` */
  view(): AiSettings {
    const settings = this.#settings();
    const known = new Set(this.#keys.known());
    return {
      ...settings,
      sources: settings.sources.map(({ id, api, url, europe }) => ({
        id,
        api,
        url,
        europe,
        key_set: known.has(id),
      })),
      models: settings.models.map((model) => ({ ...model, known_price: priceOf(settings, model) })),
    };
  }

  /** `admin.ai.set` */
  async set(patch: z.input<typeof AiSettingsPatch>): Promise<AiSettings> {
    const given = AiSettingsPatch.parse(patch);
    const before = this.#settings();
    const { sources = [], ...rest } = given;
    const next: Settings = {
      enabled: rest.enabled ?? before.enabled,
      europe_only: rest.europe_only ?? before.europe_only,
      budgets: rest.budgets ?? before.budgets,
      models: rest.models ?? before.models,
      sources:
        given.sources === undefined
          ? before.sources
          : sources.map(({ id, api, url, europe }) => ({ id, api, url, europe })),
    };
    this.#check(next);
    // A key never follows a source to another address: whoever moves it gives the key again.
    const moved = (id: string) => {
      const [old, now] = [before.sources, next.sources].map((all) => all.find((s) => s.id === id));
      return old?.api !== now?.api || old?.url !== now?.url;
    };
    if (given.sources !== undefined) {
      const keys = new Map(sources.map((s) => [s.id, s.key]));
      for (const id of this.#keys.known())
        if (!keys.has(id) || keys.get(id) === null || (keys.get(id) === undefined && moved(id)))
          this.#keys.delete(id);
      for (const [id, key] of keys) if (typeof key === "string") await this.#keys.set(id, key);
    }
    this.#sql.exec("INSERT OR REPLACE INTO sf_ai_setting (name, value) VALUES ('settings', ?)", [
      JSON.stringify(next),
    ]);
    return this.view();
  }

  #check(settings: Settings): void {
    const twice = (names: string[]) => names.find((name, i) => names.indexOf(name) !== i);
    const source = twice(settings.sources.map((s) => s.id));
    if (source !== undefined) refuse("precondition_failed", `Two sources are named \`${source}\`.`);
    const model = twice(settings.models.map((m) => m.name));
    if (model !== undefined) refuse("precondition_failed", `Two models are named \`${model}\`.`);
    for (const { name, source: from } of settings.models)
      if (!settings.sources.some((s) => s.id === from))
        refuse("precondition_failed", `The model \`${name}\` names no source: \`${from}\`.`);
    for (const { id, api, url } of settings.sources) {
      if (api === "compatible" && url === null)
        refuse("precondition_failed", `The source \`${id}\` needs the address of its server.`);
      if (url === null) continue;
      const address = new URL(url);
      if (address.protocol !== "https:" && address.protocol !== "http:")
        refuse("precondition_failed", `The source \`${id}\` needs an http or https address.`);
      if (address.username !== "" || address.password !== "" || address.search !== "")
        refuse("precondition_failed", `The address of \`${id}\` holds no password and no query.`);
      if (this.#options.anyAddress) continue;
      const why = refusedAddress(address, [address.hostname], { development: false });
      if (why !== null)
        refuse("precondition_failed", `This server reaches public https addresses only (${id}).`);
    }
  }

  /** The models an app may ask for. */
  models(): AiModelInfo[] {
    const settings = this.#settings();
    if (!settings.enabled) return [];
    const keys = new Set(this.#keys.known());
    return settings.models.flatMap(({ name, model, source: id }) => {
      const source = settings.sources.find((s) => s.id === id);
      const usable =
        source !== undefined &&
        (keys.has(id) || !needsKey(source.api)) &&
        (source.europe || !settings.europe_only);
      return usable ? [{ name, model, source: id, europe: source.europe }] : [];
    });
  }

  /** Finds who serves the call and counts it at its highest cost, or refuses it. */
  async reserve(request: AiRequest): Promise<AiReservation> {
    // Read first: from here to the count, nothing else runs.
    const named = this.#settings().models.find((m) => m.name === request.model);
    const key = named === undefined ? undefined : await this.#keys.open(named.source);

    const settings = this.#settings();
    if (!settings.enabled || settings.models.length === 0)
      refuse("ai_not_configured", "The Organization has not set up AI yet.");
    const model = settings.models.find((m) => m.name === request.model);
    const source = settings.sources.find((s) => s.id === model?.source);
    if (model === undefined || source === undefined)
      return refuse(
        "model_refused",
        `The Organization has no model \`${request.model}\`. It has: ${settings.models.map((m) => m.name).join(", ")}.`,
      );
    if (settings.europe_only && !source.europe)
      refuse(
        "model_refused",
        `The Organization keeps AI in Europe, and \`${request.model}\` is served elsewhere.`,
      );
    if (key === undefined && needsKey(source.api))
      refuse("ai_not_configured", `The source \`${source.id}\` has no key yet.`);

    const price = priceOf(settings, model);
    const cost = price === null ? 0 : highest(price, request.input, request.output);
    const now = this.#options.now();
    const month = now.slice(0, 7);
    const { app, person } = request;
    const { budgets } = settings;
    const limits: [string, AiLimit | undefined, string, string[]][] = [
      ["of the Organization", budgets.organization, "", []],
      ["of this app", budgets.apps?.[app] ?? budgets.app, "AND app = ?", [app]],
      ...(person === null
        ? []
        : ([["of this person", budgets.person, "AND person = ?", [person]]] as [
            string,
            AiLimit | undefined,
            string,
            string[],
          ][])),
    ];
    for (const [whose, limit, where, params] of limits) {
      const most = limit?.cost_micros ?? null;
      const tokens = limit?.tokens ?? null;
      if (most === null && tokens === null) continue;
      if (most !== null && price === null)
        refuse(
          "model_refused",
          `The price of \`${request.model}\` is not known, so no budget can hold it: an admin gives it.`,
        );
      const row = this.#sql.exec(
        `SELECT COALESCE(SUM(cost), 0), COALESCE(SUM(input + output), 0) FROM sf_ai_spent
         WHERE month = ? ${where}`,
        [month, ...params],
      ).rows[0];
      if (
        (most !== null && Number(row?.[0]) + cost > most) ||
        (tokens !== null && Number(row?.[1]) + request.input + request.output > tokens)
      )
        refuse("budget_exhausted", `The month's AI budget ${whose} cannot pay for this call.`, {
          retry_after: secondsToNextMonth(now),
        });
    }

    const id = this.#options.id();
    const counted = { input: request.input, output: request.output, cached: 0, cost };
    this.#sql.transaction(() => {
      this.#sql.exec(
        `INSERT INTO sf_ai_call (id, month, app, person, model, input, output, cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, month, app, person ?? "", model.model, counted.input, counted.output, cost],
      );
      this.#count([month, app, person ?? "", model.model], 1, counted);
    });
    return {
      id,
      source: { id: source.id, api: source.api, url: source.url },
      key: key ?? null,
      model: model.model,
      price,
    };
  }

  /** Counts a call at its real cost. Says nothing of one already settled. */
  settle(id: string, real: { input: number; output: number; cached: number; cost: number }): void {
    this.#sql.transaction(() => {
      const row = this.#sql.exec(
        "SELECT month, app, person, model, input, output, cost FROM sf_ai_call WHERE id = ?",
        [id],
      ).rows[0];
      if (row === undefined) return;
      const [month, app, person, model, input, output, cost] = row;
      this.#sql.exec("DELETE FROM sf_ai_call WHERE id = ?", [id]);
      this.#count([String(month), String(app), String(person), String(model)], 0, {
        input: real.input - Number(input),
        output: real.output - Number(output),
        cached: real.cached,
        cost: real.cost - Number(cost),
      });
    });
  }

  #count(
    whose: [month: string, app: string, person: string, model: string],
    calls: number,
    sums: { input: number; output: number; cached: number; cost: number },
  ): void {
    this.#sql.exec(
      `INSERT INTO sf_ai_spent (month, app, person, model, calls, input, output, cached, cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (month, app, person, model) DO UPDATE SET calls = calls + excluded.calls,
         input = input + excluded.input, output = output + excluded.output,
         cached = cached + excluded.cached, cost = cost + excluded.cost`,
      [...whose, calls, sums.input, sums.output, sums.cached, sums.cost],
    );
  }

  /** `admin.ai.usage` */
  usage(asked?: string): AiUsageReport {
    const month = asked ?? this.#options.now().slice(0, 7);
    const by = (column: string) =>
      this.#sql
        .exec(
          `SELECT ${column}, SUM(calls), SUM(input), SUM(output), SUM(cached), SUM(cost)
           FROM sf_ai_spent WHERE month = ? GROUP BY 1 ORDER BY 6 DESC, 1`,
          [month],
        )
        .rows.map(([name, ...sums]) => {
          const [calls = 0, input = 0, output = 0, cached = 0, cost_micros = 0] = sums.map(Number);
          return { name: String(name), sums: { calls, input, output, cached, cost_micros } };
        });
    const none = { calls: 0, input: 0, output: 0, cached: 0, cost_micros: 0 };
    return {
      month,
      total: by("''")[0]?.sums ?? none,
      by_app: by("app").map(({ name, sums }) => ({ app: name, ...sums })),
      by_person: by("person").map(({ name, sums }) => ({ person: name || null, ...sums })),
      by_model: by("model").map(({ name, sums }) => ({ model: name, ...sums })),
    };
  }
}

const needsKey = (api: AiApi) => api !== "compatible" && api !== "simulated";

function secondsToNextMonth(now: string): number {
  const at = new Date(now);
  const next = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1);
  return Math.ceil((next - at.getTime()) / 1000);
}
