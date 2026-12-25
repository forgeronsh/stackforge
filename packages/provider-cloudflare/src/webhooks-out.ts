/**
 * The addresses the events of an Organization's apps are sent to (sf-members::webhooks in
 * TypeScript). Their secrets are in the Vault, under a label no app has: an app that is asked
 * for them finds nothing.
 */
import type { WebhookChange } from "@stackforge/contracts/webhooks-out";
import {
  OLD_SECRET_SECONDS,
  newWebhookSecret,
  refusedHost,
  ulid,
  type WebhookTarget,
  type WebhookTry,
} from "@stackforge/host-core";
import type { DurableSqlStorage } from "./sql.ts";

type Sql = DurableSqlStorage["sql"];

/** Not in a backup: a restored Organization writes to nobody until its owner says so again. */
export const WEBHOOK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS webhook_out (id TEXT PRIMARY KEY, app TEXT NOT NULL,
    url TEXT NOT NULL, events TEXT NOT NULL, stopped TEXT, renewed INTEGER,
    created INTEGER NOT NULL, created_by TEXT NOT NULL, tried_at TEXT, tried_status INTEGER)`,
  `CREATE INDEX IF NOT EXISTS webhook_out_app ON webhook_out (app)`,
];

/** What an app sends to at most. */
const WEBHOOKS_PER_APP = 20;

export interface WebhookView {
  id: string;
  app: string;
  url: string;
  events: string[];
  /** `admin`: an owner stopped it. `gone`: the address answered 410. Null: it is on. */
  stopped: "admin" | "gone" | null;
  created: number;
  /** The last try: `status` is null when nobody answered. Null: nothing was sent yet. */
  last: WebhookTry | null;
}

/** What a caller did wrong, in a sentence they can read. */
export class WebhookError extends Error {}

/** Where the secrets are: `slot` is `now`, or `before` while the one replaced still signs. */
export interface WebhookSecrets {
  get(id: string, slot: "now" | "before"): Promise<string | undefined>;
  set(id: string, slot: "now" | "before", value: string): Promise<unknown>;
  forget(id: string): void;
}

export class WebhookStore {
  constructor(
    private readonly sql: Sql,
    private readonly secrets: WebhookSecrets,
  ) {}

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.sql.exec(query, ...params).raw());
  }

  list(): WebhookView[] {
    return this.#rows(
      `SELECT id, app, url, events, stopped, created, tried_at, tried_status FROM webhook_out
       ORDER BY app, created, id`,
    ).map(([id, app, url, events, stopped, created, at, status]) => ({
      id: String(id),
      app: String(app),
      url: String(url),
      events: JSON.parse(String(events)) as string[],
      stopped: stopped as WebhookView["stopped"],
      created: Number(created),
      last:
        at === null ? null : { at: String(at), status: status === null ? null : Number(status) },
    }));
  }

  /**
   * Makes one change; a new secret is told here and never again. `find` gives the id of an app and
   * the events it lets out.
   */
  async change(
    change: WebhookChange,
    by: string,
    now: number,
    find: (app: string) => { app: string; leaving: readonly string[] },
    ownDomains: readonly string[],
  ): Promise<{ id: string; secret: string } | null> {
    if (change.do === "add") {
      const { app, leaving } = find(change.app);
      checkEvents(change.app, change.events, leaving);
      checkAddress(change.url, ownDomains);
      const [count] = this.#rows("SELECT count(*) FROM webhook_out WHERE app = ?", app)[0] ?? [];
      if (Number(count) >= WEBHOOKS_PER_APP)
        throw new WebhookError(`${change.app} sends to ${WEBHOOKS_PER_APP} addresses at most.`);
      const id = `whk_${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
      const secret = newWebhookSecret();
      await this.secrets.set(id, "now", secret);
      this.sql.exec(
        "INSERT INTO webhook_out (id, app, url, events, created, created_by) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        app,
        change.url,
        JSON.stringify(change.events),
        now,
        by,
      );
      return { id, secret };
    }
    const { id } = change;
    const app = this.#rows("SELECT app FROM webhook_out WHERE id = ?", id)[0]?.[0];
    if (app === undefined) throw new WebhookError(`There is no webhook ${id}.`);
    switch (change.do) {
      case "events":
        checkEvents(String(app), change.events, find(String(app)).leaving);
        this.sql.exec(
          "UPDATE webhook_out SET events = ? WHERE id = ?",
          JSON.stringify(change.events),
          id,
        );
        return null;
      case "stop":
      case "start":
        this.#stop(id, change.do === "stop" ? "admin" : null);
        return null;
      case "new-secret": {
        const secret = newWebhookSecret();
        const old = await this.secrets.get(id, "now");
        if (old !== undefined) await this.secrets.set(id, "before", old);
        await this.secrets.set(id, "now", secret);
        this.sql.exec("UPDATE webhook_out SET renewed = ? WHERE id = ?", now, id);
        return { id, secret };
      }
      case "remove":
        this.sql.exec("DELETE FROM webhook_out WHERE id = ?", id);
        this.secrets.forget(id);
        return null;
    }
  }

  /** The app is erased: its addresses and their secrets go too. */
  forgetApp(app: string): void {
    for (const [id] of this.#rows("DELETE FROM webhook_out WHERE app = ? RETURNING id", app))
      this.secrets.forget(String(id));
  }

  #stop(id: string, why: WebhookView["stopped"]): void {
    this.sql.exec("UPDATE webhook_out SET stopped = ? WHERE id = ?", why, id);
  }

  listening(app: string, event: string): string[] {
    return this.#rows(
      `SELECT id FROM webhook_out WHERE app = ? AND stopped IS NULL
         AND EXISTS (SELECT 1 FROM json_each(events) WHERE value = ?) ORDER BY created, id`,
      app,
      event,
    ).map(([id]) => String(id));
  }

  async open(app: string, id: string, event: string, now: number): Promise<WebhookTarget | null> {
    if (!this.listening(app, event).includes(id)) return null;
    const [url, renewed] =
      this.#rows("SELECT url, renewed FROM webhook_out WHERE id = ?", id)[0] ?? [];
    const old = renewed !== null && now - Number(renewed) < OLD_SECRET_SECONDS;
    const secrets = await Promise.all([
      this.secrets.get(id, "now"),
      old ? this.secrets.get(id, "before") : undefined,
    ]);
    const known = secrets.filter((secret) => secret !== undefined);
    return known.length === 0 ? null : { url: String(url), secrets: known };
  }

  tried(app: string, id: string, { at, status }: WebhookTry): void {
    this.sql.exec(
      "UPDATE webhook_out SET tried_at = ?, tried_status = ? WHERE id = ? AND app = ?",
      at,
      status,
      id,
      app,
    );
    if (status === 410) this.#stop(id, "gone");
  }
}

function checkEvents(app: string, events: readonly string[], leaving: readonly string[]): void {
  const unknown = events.find((event) => !leaving.includes(event));
  if (unknown === undefined) return;
  const sends = leaving.length === 0 ? "it sends none" : `it sends ${leaving.join(", ")}`;
  throw new WebhookError(`${app} does not send the event ${unknown}: ${sends}.`);
}

function checkAddress(text: string, ownDomains: readonly string[]): void {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (url === null || url.username !== "" || url.password !== "")
    throw new WebhookError("Give the whole address, https://..., without a password in it.");
  if (refusedHost(url, { development: false, anyPort: true, ownDomains }) !== null)
    throw new WebhookError("A webhook goes to an https address with a public name.");
}
