/**
 * Forgeron Cloud's control plane (P2-18): the list of Organizations, who owns each, and the
 * steps that create and delete one. Creating an Organization sets up its Org Host (its handle,
 * what it trusts, its nightly backup) and invites its first admin; its addresses answer at once.
 * Deleting one erases its Org Host, apps, data and backups, and its addresses answer 404.
 *
 * One object for the whole platform in phase 2; the list moves to a database when it grows.
 */
import { DurableObject } from "cloudflare:workers";
import type { TrustRoot } from "@stackforge/contracts/trust";

import { NAME } from "./address.ts";
import type { OrgBindings, OrgHostObject } from "./org.ts";

/** The bindings of the control plane. */
export interface ControlBindings extends OrgBindings {
  SF_ORG_HOST: DurableObjectNamespace<OrgHostObject>;
  /** The trust root every new Organization starts from (`stackforge.trust-root/1`, JSON). */
  SF_TRUST_ROOT: string;
}

/**
 * Handles that would read as the platform's own addresses, or pass for it: never an
 * Organization's.
 */
export const RESERVED_HANDLES = new Set([
  "account",
  "accounts",
  "admin",
  "api",
  "app",
  "apps",
  "cloud",
  "console",
  "docs",
  "forgeron",
  "help",
  "font",
  "hub",
  "icons",
  "login",
  "mail",
  "mcp",
  "sign-in",
  "stackforge",
  "status",
  "support",
  "ui",
  "www",
]);

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export interface Organization {
  handle: string;
  name: string;
  owner: string;
  created: number;
}

export type CreateRefusal =
  | "invalid_handle"
  | "reserved_handle"
  | "handle_taken"
  | "invalid_name"
  | "invalid_email";

/** What creating an Organization gives: the first admin's invitation, for the mail. */
export interface Created {
  ok: true;
  organization: Organization;
  invitation: { email: string; token: string; expires: number };
}

export class ControlObject extends DurableObject<ControlBindings> {
  constructor(ctx: DurableObjectState, env: ControlBindings) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS organization (handle TEXT PRIMARY KEY,
      name TEXT NOT NULL, owner TEXT NOT NULL, created INTEGER NOT NULL,
      deleting INTEGER NOT NULL DEFAULT 0)`);
  }

  #org(handle: string): DurableObjectStub<OrgHostObject> {
    return this.env.SF_ORG_HOST.get(this.env.SF_ORG_HOST.idFromName(handle));
  }

  #find(handle: string): Organization | null {
    const row = Array.from(
      this.ctx.storage.sql
        .exec("SELECT handle, name, owner, created FROM organization WHERE handle = ?", handle)
        .raw(),
    )[0];
    return row
      ? {
          handle: String(row[0]),
          name: String(row[1]),
          owner: String(row[2]),
          created: Number(row[3]),
        }
      : null;
  }

  /** Whether an Organization answers at `handle`: the front door asks before anything else. */
  exists(handle: string): boolean {
    const row = Array.from(
      this.ctx.storage.sql.exec("SELECT deleting FROM organization WHERE handle = ?", handle).raw(),
    )[0];
    return row !== undefined && Number(row[0]) === 0;
  }

  /** The name of the Organization at `handle`, while it answers; `null` otherwise. */
  nameOf(handle: string): string | null {
    return this.exists(handle) ? (this.#find(handle)?.name ?? null) : null;
  }

  /** The Organizations a developer account owns. */
  organizations(owner: string): Organization[] {
    return Array.from(
      this.ctx.storage.sql
        .exec(
          `SELECT handle, name, owner, created FROM organization WHERE owner = ? AND deleting = 0
           ORDER BY handle`,
          owner,
        )
        .raw(),
      ([handle, name, by, created]) => ({
        handle: String(handle),
        name: String(name),
        owner: String(by),
        created: Number(created),
      }),
    );
  }

  /**
   * Creates an Organization for the account `owner`: its Org Host learns its handle and trust
   * root, and `adminEmail` is invited into its admin team.
   */
  async create(input: {
    handle: string;
    name: string;
    owner: string;
    adminEmail: string;
  }): Promise<Created | { ok: false; reason: CreateRefusal }> {
    const handle = input.handle.trim().toLowerCase();
    const name = input.name.trim();
    if (!NAME.test(handle)) return { ok: false, reason: "invalid_handle" };
    if (RESERVED_HANDLES.has(handle)) return { ok: false, reason: "reserved_handle" };
    if (name === "" || name.length > 100) return { ok: false, reason: "invalid_name" };
    if (!EMAIL.test(input.adminEmail.trim())) return { ok: false, reason: "invalid_email" };
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.#find(handle)) return { ok: false, reason: "handle_taken" } as const;
      const org = this.#org(handle);
      await org.configureOrganization({
        handle,
        root: JSON.parse(this.env.SF_TRUST_ROOT) as TrustRoot,
      });
      const invited = await org.invite(input.adminEmail, ["admin"], null);
      const organization = {
        handle,
        name,
        owner: input.owner,
        created: Math.floor(Date.now() / 1000),
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO organization (handle, name, owner, created) VALUES (?, ?, ?, ?)",
        handle,
        name,
        input.owner,
        organization.created,
      );
      return {
        ok: true,
        organization,
        invitation: { email: invited.email, token: invited.token, expires: invited.expires },
      } as const;
    });
  }

  /**
   * Deletes an Organization its owner names: it stops answering first, then everything it holds
   * is erased (apps, data, backups). The handle is free again afterwards.
   */
  async remove(handle: string, owner: string): Promise<{ ok: boolean }> {
    const found = this.#find(handle);
    if (found === null || found.owner !== owner) return { ok: false };
    // It stops answering now; if the erasing fails, the row stays, marked, for another try.
    this.ctx.storage.sql.exec("UPDATE organization SET deleting = 1 WHERE handle = ?", handle);
    await this.#org(handle).destroy();
    this.ctx.storage.sql.exec("DELETE FROM organization WHERE handle = ?", handle);
    return { ok: true };
  }
}
