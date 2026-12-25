import { brand, type Branded } from "./definition.ts";

/*
 * app.ts: what the app is and what it asks for. Everything is a literal: the Static Analyser
 * reads it without running it, and it becomes the sections app, access, permissions, data,
 * connectors and resources of manifest 4. The level of a permission belongs to the catalog
 * (`permissions.ts` of the contracts); the app repeats it so the sealed manifest reads alone.
 */

export type Interface = "web" | "api" | "mcp" | "cli";

export interface PermissionRequest {
  level: "standard" | "sensitive" | "system";
  /** Shown to the admin who installs the app. Required for sensitive and system. */
  why?: string;
  /** What the permission reaches: hosts for `network.fetch`. */
  targets?: string[];
}

export interface RealtimeChannel {
  access: string;
  presence: boolean;
  send?: string;
  authorize?: string;
}

/** Enclave fields the app asks an owner of the Organization for: nothing opens before they agree. */
export interface DataRequest {
  /** What the fields are about, as the owner reads it: `hr.payroll`. */
  domain: string;
  /** `write` closes new values too. */
  mode: "read" | "write";
  /** The fields declared with `sealed()`: `employees.iban`. */
  fields: string[];
  why: string;
}

export interface AppOptions {
  /** `<owner>.<name>`, like `moreau.crm`. */
  id: string;
  name: string;
  summary?: string;
  description?: string;
  /**
   * The mark of the app in the launcher and the hub: a file of `public/`, named as the bundle
   * holds it (`assets/icon.svg` for `public/icon.svg`). SVG, PNG or WebP, square.
   */
  icon?: string;
  modules: string[];
  /** Ways in the app offers; default: web, api and cli. */
  interfaces?: Interface[];
  access?: {
    /** The app's own levels besides read, write, delete and admin: name to label. */
    levels?: Record<string, string>;
    profiles?: Record<string, { label?: string; levels: string[]; default?: boolean }>;
  };
  permissions?: Record<string, PermissionRequest>;
  data?: DataRequest[];
  connectors?: Record<
    string,
    {
      /**
       * `http`: an API at an address an admin gives, with its key. `google`, `microsoft`:
       * an account there. `oauth2`: an account at another service, whose addresses an admin
       * gives. `postgres`, `mysql`: a database, with the name and the password an admin gives.
       */
      type: "http" | "google" | "microsoft" | "oauth2" | "postgres" | "mysql";
      /** `application`: one account for the app, connected by an admin. `delegated`: each person's own. */
      mode: "delegated" | "application";
      /** What the app may do with the account, in the service's own words. */
      scopes?: string[];
      /** For a database: its statements may change something. Without it, they only read. */
      write?: boolean;
      why: string;
    }
  >;
  /** Secrets the admin sets, by name, like environment variables. */
  secrets?: string[] | Record<string, { why?: string }>;
  personSecrets?: Record<string, { label: string; why: string; help?: string; kind?: string }>;
  /**
   * The people who are no members and sign in to this app alone, with a code sent by mail.
   * `signUp`: `invited`, those the app invites, or `open`, whoever asks. `keep`: how long a guest
   * and their rows are kept after their last visit (`90 days`, `12 months`). With the permission
   * `guests.sign-in`.
   */
  guests?: { signUp: "invited" | "open"; keep: string };
  /**
   * Realtime channels, by name: who may listen (`access`, a level of the app), whether people
   * show as present, who may send from a page (`send`; absent: only the app's actions publish)
   * and the action that decides for one instance (`authorize`, given `{ channel, key }`).
   */
  realtime?: Record<string, RealtimeChannel>;
  /** Own resources beyond the database, which tables imply: kv, files (blob), queue. */
  resources?: {
    kv?: { why?: string };
    blob?: { why?: string; maxSize: string; types: string[] };
    queue?: { why?: string };
  };
}

export type AppDefinition = Readonly<AppOptions> & Branded;

/** `export default app({ ... })` in app.ts. */
export function app<const O extends AppOptions>(options: O): Readonly<O> & Branded {
  return brand(Object.freeze({ ...options }), {
    kind: "app",
    name: options.id,
    options,
    schemas: {},
  });
}

export interface ModuleOptions {
  name: string;
  description?: string;
  /** The only modules whose public API (`index.ts`) this one can reach. */
  uses?: string[];
}

/** `export default module({ name: "deals", uses: ["companies"] })` in module.ts. */
export function module<const O extends ModuleOptions>(options: O): Readonly<O> & Branded {
  return brand(Object.freeze({ ...options }), {
    kind: "module",
    name: options.name,
    module: options.name,
    options,
    schemas: {},
  });
}

/** The permissions an app definition grants, by id. */
export function requestedPermissions(definition: AppOptions): string[] {
  return Object.keys(definition.permissions ?? {});
}

/** The names of the connectors an app definition declares. */
export function declaredConnectors(definition: AppOptions): string[] {
  return Object.keys(definition.connectors ?? {});
}

/** The secret names an app definition declares. */
export function declaredSecrets(definition: AppOptions): string[] {
  const secrets = definition.secrets ?? [];
  return Array.isArray(secrets) ? [...secrets] : Object.keys(secrets);
}

/** The names of the secrets each person gives their own value of (`personSecrets`). */
export function declaredPersonSecrets(definition: AppOptions): string[] {
  return Object.keys(definition.personSecrets ?? {});
}
