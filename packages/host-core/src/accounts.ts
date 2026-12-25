/**
 * The accounts an Organization's apps act with (`connectors` of type `google`, `microsoft` or
 * `oauth2`): connected by a person who says yes at the service, kept sealed, and renewed here.
 * An app never sees a token, and neither does its App Host for longer than a call.
 *
 * `crates/sf-serve/src/accounts.rs` is the same in Rust.
 */
import {
  Connection,
  OAuthClient,
  hostError,
  oauthProviders,
  type OAuthProvider,
} from "@stackforge/contracts/host-api";

import { AGENT_PATH, agentAddress } from "./agents.ts";
import { toBase64Url, utf8 } from "./bytes.ts";
import {
  connectionKey,
  isDatabase,
  isGivenWhole,
  readConnection,
  refusedConnection,
  type ConnectorDeclaration,
} from "./connectors.ts";
import { Failure } from "./failure.ts";
import type { Outside } from "./http.ts";
import {
  accountLabel,
  authorizeAddress,
  codeCall,
  missingScopes,
  ownService,
  providerService,
  readTokens,
  renewalCall,
  type OAuthService,
  type Tokens,
} from "./oauth.ts";

/** The label the clients of the Organization are kept under: no app can be called this. */
export const OAUTH_LABEL = "sf:oauth";
/** The label the agents of the Organization are kept under. */
const AGENTS_LABEL = "sf:agents";
/** Where a person starts connecting an account, on the app's own address. */
export const CONNECT_PATH = "/_sf/connect/";
/** Where the services send people back, on the Organization's address. */
export const CONNECTED_PATH = "/_sf/connect/callback";
/** How long a person has to say yes. */
const FLOW_MS = 10 * 60 * 1000;
/** An access is renewed this long before its end. */
const MARGIN_MS = 60 * 1000;

/** The name an account is kept under, next to its connector. */
export const accountKey = (connector: string): string => `${connectionKey(connector)}/account`;

export const isOAuthProvider = (type: string): type is OAuthProvider =>
  (oauthProviders as readonly string[]).includes(type);

/** An account as the Vault keeps it. */
interface Account {
  label: string | null;
  access: string;
  refresh: string | null;
  expires: number | null;
  /** The client it was connected with, and the scopes asked then. */
  client: string;
  scopes: string[];
  /** Who connected it, and when. */
  by: string;
  at: string;
}

/** Someone on their way to a service. */
interface Flow {
  app: string;
  connector: string;
  /** Who started, and has to be the one who comes back. */
  by: string;
  /** Whose account it will be: empty for the app's. */
  person: string;
  verifier: string;
  redirect: string;
  back: string | null;
  until: number;
}

export interface AccountsDeps {
  /** The Vault, by app, person (empty for the app's own) and name. */
  open(app: string, person: string, name: string): Promise<string | undefined>;
  keep(app: string, person: string, name: string, value: string, by: string): Promise<unknown>;
  /** Whether there was one. */
  forget(app: string, person: string, name: string): boolean;
  /** What is kept for the app itself, by name: when and by whom. */
  known(app: string): ReadonlyMap<string, { at: string; by: string }>;
  /** The connectors the live version of `app` declares. */
  declared(app: string): readonly ConnectorDeclaration[];
  flows: {
    put(state: string, flow: string, until: number): void;
    /** Gives a flow once. */
    take(state: string): string | null;
  };
  outside: Outside;
  now(): number;
  random(): string;
  ownDomains: readonly string[];
  /** Where the services send people back (`CONNECTED_PATH`): what an admin registers there. */
  callback(): string;
  /** The agents that are connected now. Absent, this host has none (`agents.ts`). */
  agents?: { connected(name: string): number; close(name: string): void };
}

/** The Administration ops answered here. */
type AdminOp =
  | "admin.connectors.list"
  | "admin.connectors.set"
  | "admin.connectors.connect"
  | "admin.connectors.delete"
  | "admin.oauth.list"
  | "admin.oauth.set"
  | "admin.oauth.delete"
  | "admin.agents.list"
  | "admin.agents.create"
  | "admin.agents.delete";
export const isAccountsOp = (op: string): op is AdminOp =>
  /^admin\.(connectors|oauth|agents)\./.test(op);

export type Started = { ok: true; url: string } | { ok: false; why: string };
export type Finished =
  | { ok: true; app: string; connector: string; person: string; back: string | null }
  | { ok: false; why: string };

const failure = (why: string) => new Failure(hostError("unavailable", why));

export class Accounts {
  readonly #deps: AccountsDeps;
  /** The renewals under way. A service may give a token to renew with once: one call at a time. */
  readonly #renewals = new Map<string, Promise<Account | null>>();

  constructor(deps: AccountsDeps) {
    this.#deps = deps;
  }

  /**
   * What a call through a connector uses now, or undefined when it is not connected. `person`:
   * whose ticket it is. `stale`: the token the service just refused.
   */
  async connection(
    app: string,
    name: string,
    person: string | null,
    stale?: string,
  ): Promise<Connection | undefined> {
    const declared = this.#deps.declared(app).find((c) => c.name === name);
    if (declared === undefined) return undefined;
    if (isGivenWhole(declared.type)) return (await this.#kept(app, name)) ?? undefined;
    const slot = declared.mode === "delegated" ? person : "";
    const service = await this.#service(app, declared);
    if (service === null || slot === null) return undefined;
    let account = await this.#account(app, slot, name);
    if (account === null || !fits(account, service, declared)) return undefined;
    if (account.access === stale || ends(account, this.#deps.now() + MARGIN_MS))
      account = await this.#renewed(app, slot, name, service, account, stale);
    if (account === null) return undefined;
    return {
      url: service.url,
      auth: { kind: "bearer", token: account.access },
      account: { label: account.label, hosts: service.hosts },
    };
  }

  /** The connection an admin gave for a connector. */
  async #kept(app: string, name: string): Promise<Connection | null> {
    const kept = await this.#deps.open(app, "", connectionKey(name));
    return kept === undefined ? null : readConnection(kept);
  }

  async client(provider: OAuthProvider): Promise<OAuthClient | null> {
    const kept = await this.#deps.open(OAUTH_LABEL, "", provider);
    return kept === undefined ? null : (OAuthClient.safeParse(JSON.parse(kept)).data ?? null);
  }

  /** The agent a token was given to, or null. */
  async agentOf(token: string): Promise<string | null> {
    const name = /^sfa\.([a-z0-9-]+)\./.exec(token)?.[1];
    if (name === undefined) return null;
    const kept = await this.#deps.open(AGENTS_LABEL, "", name);
    // Compared as digests: how long it takes says nothing of the token.
    return kept !== undefined && kept === (await s256(token)) ? name : null;
  }

  async #agents(op: AdminOp, name: string, by: string) {
    const { agents, keep, forget, known, callback, random } = this.#deps;
    if (agents === undefined)
      return {
        ok: false as const,
        why: "This host has no agents: it reaches the network it is in by itself.",
      };
    const url = new URL(AGENT_PATH, callback()).href;
    if (op === "admin.agents.list") {
      const all = Array.from(known(AGENTS_LABEL), ([agent, set]) => ({
        name: agent,
        connected: agents.connected(agent),
        created_at: set.at,
        created_by: set.by,
      }));
      return { ok: true as const, value: { url, agents: all } };
    }
    agents.close(name);
    if (op === "admin.agents.delete")
      return { ok: true as const, value: { deleted: forget(AGENTS_LABEL, "", name) } };
    const token = `sfa.${name}.${random()}`;
    await keep(AGENTS_LABEL, "", name, await s256(token), by);
    return { ok: true as const, value: { url, token } };
  }

  async #service(app: string, declared: ConnectorDeclaration): Promise<OAuthService | null> {
    if (isOAuthProvider(declared.type)) {
      const client = await this.client(declared.type);
      return client === null ? null : providerService(declared.type, client);
    }
    const kept = await this.#kept(app, declared.name);
    return kept === null ? null : ownService(kept);
  }

  /** The account of `person` (empty: the app's), without a call outside; null, none that fits. */
  async #connected(
    app: string,
    declared: ConnectorDeclaration,
    person: string,
  ): Promise<Account | null> {
    const service = await this.#service(app, declared);
    const account = service && (await this.#account(app, person, declared.name));
    return account && fits(account, service, declared) ? account : null;
  }

  /** What a person sees of the accounts `app` asks them for. */
  async ofPerson(
    app: string,
    person: string,
  ): Promise<
    { name: string; type: string; why: string; connected: boolean; account: string | null }[]
  > {
    const mine = this.#deps.declared(app).filter((c) => c.mode === "delegated");
    return Promise.all(
      mine.map(async (declared) => {
        const account = await this.#connected(app, declared, person);
        const { name, type, why } = declared;
        return { name, type, why, connected: account !== null, account: account?.label ?? null };
      }),
    );
  }

  async #account(app: string, person: string, name: string): Promise<Account | null> {
    const kept = await this.#deps.open(app, person, accountKey(name));
    return kept === undefined ? null : (JSON.parse(kept) as Account);
  }

  #renewed(
    app: string,
    person: string,
    name: string,
    service: OAuthService,
    seen: Account,
    stale: string | undefined,
  ): Promise<Account | null> {
    const key = JSON.stringify([app, person, name]);
    const running = this.#renewals.get(key);
    if (running !== undefined) return running;
    const renewal = this.#renew(app, person, name, service, seen, stale).finally(() =>
      this.#renewals.delete(key),
    );
    this.#renewals.set(key, renewal);
    return renewal;
  }

  async #renew(
    app: string,
    person: string,
    name: string,
    service: OAuthService,
    seen: Account,
    stale: string | undefined,
  ): Promise<Account | null> {
    // Another renewal may have ended between the reading and here.
    const account = await this.#account(app, person, name);
    if (account === null || account.access !== seen.access) return account;
    const now = this.#deps.now();
    // Its last minute still serves when the service cannot renew it.
    const serves = account.access !== stale && !ends(account, now);
    if (account.refresh === null) {
      if (serves) return account;
      this.#deps.forget(app, person, accountKey(name));
      return null;
    }
    let answer;
    try {
      answer = readTokens(await this.#deps.outside(renewalCall(service, account.refresh)), now);
    } catch (error) {
      if (serves) return account;
      throw error;
    }
    // Disconnected or connected again meanwhile: what came back is no longer theirs to keep.
    const still = await this.#account(app, person, name);
    if (still?.refresh !== account.refresh) return still;
    if (!answer.ok) {
      if (answer.over) {
        this.#deps.forget(app, person, accountKey(name));
        return null;
      }
      if (serves) return account;
      throw failure(`The service of \`${name}\` did not renew the access (${answer.code}).`);
    }
    const next = accountOf(answer.tokens, account);
    await this.#deps.keep(app, person, accountKey(name), JSON.stringify(next), next.by);
    return next;
  }

  /**
   * Starts connecting an account: where to send `by`. `person` empty for the app's own account,
   * which only an admin connects: the caller checks it. `back`: the address to end at.
   */
  async start(
    app: string,
    name: string,
    who: { by: string; person: string; back: string | null },
  ): Promise<Started> {
    const declared = this.#deps.declared(app).find((c) => c.name === name);
    if (declared === undefined || isGivenWhole(declared.type))
      return { ok: false, why: `This app has no account to connect as \`${name}\`.` };
    const service = await this.#service(app, declared);
    if (service === null)
      return { ok: false, why: "An admin has to set this service up in Administration first." };
    const [state, verifier] = [this.#deps.random(), this.#deps.random()];
    const until = this.#deps.now() + FLOW_MS;
    const redirect = this.#deps.callback();
    const flow: Flow = { app, connector: name, ...who, redirect, verifier, until };
    this.#deps.flows.put(state, JSON.stringify(flow), until);
    const url = authorizeAddress(service, {
      scopes: declared.scopes ?? [],
      redirect,
      state,
      challenge: await s256(verifier),
    });
    return { ok: true, url };
  }

  /**
   * A person comes back from a service. `by`: who is signed in now. It has to be who started,
   * or someone could be led to connect their account for another person.
   */
  async finish(params: URLSearchParams, by: string | null): Promise<Finished> {
    const kept = this.#deps.flows.take(params.get("state") ?? "");
    const flow = kept === null ? null : (JSON.parse(kept) as Flow);
    if (flow === null || flow.until < this.#deps.now())
      return { ok: false, why: "This took too long or was already used. Start again." };
    if (flow.by !== by)
      return { ok: false, why: "Sign in as the person who started, then start again." };
    const { app, connector, person, back } = flow;
    const declared = this.#deps.declared(app).find((c) => c.name === connector);
    const service = declared === undefined ? null : await this.#service(app, declared);
    if (declared === undefined || service === null)
      return { ok: false, why: "This connection is no longer asked for." };
    const code = params.get("code");
    if (code === null)
      return { ok: false, why: "The service did not give the access. Nothing was connected." };
    const now = this.#deps.now();
    let answer;
    try {
      const call = codeCall(service, { code, verifier: flow.verifier, redirect: flow.redirect });
      answer = readTokens(await this.#deps.outside(call), now);
    } catch {
      return { ok: false, why: "The service cannot be reached. Try again in a moment." };
    }
    if (!answer.ok)
      return { ok: false, why: `The service refused to give the access (${answer.code}).` };
    const scopes = declared.scopes ?? [];
    const missing = missingScopes(service, scopes, answer.tokens.scopes);
    if (missing.length > 0)
      return {
        ok: false,
        why: `The app also needs: ${missing.join(", ")}. Nothing was connected.`,
      };
    const label = accountLabel(answer.tokens.identity);
    const account = accountOf(answer.tokens, {
      label,
      refresh: null,
      client: service.client.id,
      scopes: [...scopes],
      by,
      at: new Date(now).toISOString(),
    });
    await this.#deps.keep(app, person, accountKey(connector), JSON.stringify(account), by);
    return { ok: true, app, connector, person, back };
  }

  /** Forgets an account here. The service still lists the app until the person removes it. */
  disconnect(app: string, name: string, person: string): boolean {
    return this.#deps.forget(app, person, accountKey(name)) === true;
  }

  /** The Administration's ops on connectors and clients; the caller checked who asks. */
  async admin(
    op: AdminOp,
    app: string,
    args: Record<string, any>,
    by: string,
  ): Promise<{ ok: true; value: unknown } | { ok: false; why: string }> {
    const ok = (value: unknown) => ({ ok: true as const, value });
    const { keep, forget, known, callback } = this.#deps;
    if (/^admin\.agents\./.test(op)) return this.#agents(op, args.name, by);
    if (op === "admin.connectors.list")
      return ok({
        connectors: await Promise.all(this.#deps.declared(app).map((d) => this.#shown(app, d))),
      });
    if (op === "admin.oauth.list") {
      const clients = [];
      for (const [provider, { at, by: who }] of known(OAUTH_LABEL)) {
        const client = await this.client(provider as OAuthProvider);
        if (client === null) continue;
        const { client_id, tenant = null } = client;
        clients.push({ provider, client_id, tenant, updated_at: at, updated_by: who });
      }
      return ok({ callback_url: callback(), clients });
    }
    if (op === "admin.oauth.delete") return ok({ deleted: forget(OAUTH_LABEL, "", args.provider) });
    if (op === "admin.oauth.set") {
      const { provider, ...client } = args;
      if (client.tenant !== undefined && provider !== "microsoft")
        return { ok: false, why: "Only Microsoft has a tenant." };
      await keep(OAUTH_LABEL, "", provider, JSON.stringify(client), by);
      return ok({ updated_at: known(OAUTH_LABEL).get(provider)?.at });
    }
    const declared = this.#deps.declared(app).find((c) => c.name === args.name);
    if (declared === undefined)
      return { ok: false, why: `This app declares no connector ${args.name}.` };
    const key = connectionKey(declared.name);
    if (op === "admin.connectors.delete") {
      const account = forget(app, "", accountKey(declared.name));
      return ok({ deleted: forget(app, "", key) || account });
    }
    if (op === "admin.connectors.connect") {
      if (declared.mode === "delegated")
        return { ok: false, why: "Each person connects their own account from the app." };
      const started = await this.start(app, declared.name, { by, person: "", back: null });
      return started.ok ? ok({ url: started.url }) : started;
    }
    const given = { url: args.url, auth: args.auth } as Connection;
    const why = this.#refusal(declared, given);
    if (why !== null) return { ok: false, why };
    // An account never follows a connector to another service.
    const before = await this.#kept(app, declared.name);
    if (JSON.stringify(before) !== JSON.stringify(given))
      forget(app, "", accountKey(declared.name));
    await keep(app, "", key, JSON.stringify(given), by);
    return ok({ updated_at: known(app).get(key)?.at });
  }

  async #shown(app: string, declared: ConnectorDeclaration) {
    const { name, type, why, mode = "application" } = declared;
    const kept = isOAuthProvider(type) ? null : await this.#kept(app, name);
    const account =
      isGivenWhole(type) || mode === "delegated" ? null : await this.#connected(app, declared, "");
    // Of a connector each person connects, an admin sees whether they can.
    const connected = isGivenWhole(type)
      ? kept !== null
      : mode === "delegated"
        ? (await this.#service(app, declared)) !== null
        : account !== null;
    const set = kept === null ? undefined : this.#deps.known(app).get(connectionKey(name));
    return {
      name,
      type,
      why,
      mode,
      write: declared.write === true,
      connected,
      url: kept?.url ?? null,
      auth: kept?.auth.kind ?? null,
      account: account?.label ?? null,
      updated_at: account?.at ?? set?.at ?? null,
      updated_by: account?.by ?? set?.by ?? null,
    };
  }

  /** Why an admin cannot give this connection to a connector, or null when they can. */
  #refusal(declared: ConnectorDeclaration, { url, auth }: Connection): string | null {
    if (isOAuthProvider(declared.type))
      return `Set up ${declared.type} for the Organization, then connect an account.`;
    if ((declared.type === "oauth2") !== (auth.kind === "oauth2"))
      return declared.type === "oauth2"
        ? "This connector takes the addresses of an OAuth 2.0 service, and its client."
        : "This connector takes an address and its key, not an OAuth 2.0 service.";
    const through = agentAddress(url);
    if (through !== null) {
      if (auth.kind !== "none")
        return "What an agent reaches is described in its own file: give its address alone.";
      return this.#deps.agents !== undefined && this.#deps.known(AGENTS_LABEL).has(through.agent)
        ? null
        : `No agent \`${through.agent}\` here.`;
    }
    if (isDatabase(declared.type) && auth.kind !== "basic")
      return "A database takes a name and a password.";
    const given = auth.kind === "oauth2" ? [url, auth.token_url, auth.authorize_url] : [url];
    const options = { development: false, ownDomains: this.#deps.ownDomains };
    // The address people say yes at may carry a query; it is opened by their browser.
    return (
      given
        .map((address, i) =>
          refusedConnection(
            i === 2 ? (address.split("?")[0] ?? "") : address,
            options,
            declared.type,
          ),
        )
        .find((why) => why !== null) ?? null
    );
  }
}

const s256 = async (verifier: string) =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", utf8(verifier) as Uint8Array<ArrayBuffer>),
    ),
  );

const ends = (account: Account, at: number) => account.expires !== null && account.expires <= at;

/** Whether an account still serves: same client, and every scope the live version asks. */
const fits = (account: Account, service: OAuthService, declared: ConnectorDeclaration) =>
  account.client === service.client.id &&
  (declared.scopes ?? []).every((scope) => account.scopes.includes(scope));

const accountOf = (
  { access, refresh, expires }: Tokens,
  known: Omit<Account, "access" | "expires">,
): Account => ({
  ...known,
  access,
  refresh: refresh ?? known.refresh,
  expires,
});
