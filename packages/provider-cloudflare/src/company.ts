/**
 * Sign-in with the company's own accounts, for one Organization (sf-members::company in
 * TypeScript): the service its owner declared, and which member each of its accounts is. The
 * secret is in the Vault, not here.
 */
import type { CompanyChange } from "@stackforge/contracts/company";
import {
  companyName,
  discover,
  refusedHost,
  refusedIssuer,
  type CompanyClient,
  type Outside,
} from "@stackforge/host-core";

import type { DurableSqlStorage } from "./sql.ts";

export const COMPANY_SCHEMA = [
  // An account is its issuer and its subject there, never its address.
  `CREATE TABLE IF NOT EXISTS sf_company_link (issuer TEXT NOT NULL, subject TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, created INTEGER NOT NULL,
    PRIMARY KEY (issuer, subject), UNIQUE (issuer, person))`,
];

/** What the owner declared. */
interface Declared {
  client: CompanyClient;
  /** What the button of the sign-in page says. */
  name: string;
  byAddress: boolean;
  required: boolean;
  /** Whether an assistant the company approves connects without a consent screen. */
  assistants?: boolean;
  refusal: CompanyTrouble | null;
}

/** Why the service last signed nobody in, until it does again. */
interface CompanyTrouble {
  /** In seconds. */
  at: number;
  why: string;
}

/** The same, for its owner. */
export interface CompanyView {
  issuer: string;
  client_id: string;
  name: string;
  domain: string | null;
  by_address: boolean;
  /** Only admins keep another way in. */
  required: boolean;
  /** An assistant the company approves connects without asking each member. */
  assistants: boolean;
  /** How many members signed in with it. */
  people: number;
  refusal: CompanyTrouble | null;
}

/** What a caller did wrong, in a sentence they can read. */
export class CompanyError extends Error {}

export class CompanyStore {
  constructor(private readonly sql: DurableSqlStorage["sql"]) {}

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.sql.exec(query, ...params).raw());
  }

  declared(): Declared | null {
    const row = this.#rows("SELECT v FROM sf_org_config WHERE k = 'company'")[0];
    return row === undefined ? null : (JSON.parse(String(row[0])) as Declared);
  }

  view(): CompanyView | null {
    const found = this.declared();
    if (found === null) return null;
    const { client, name, byAddress, required, assistants = false, refusal } = found;
    const { issuer } = client.service;
    const [people] =
      this.#rows("SELECT count(*) FROM sf_company_link WHERE issuer = ?", issuer)[0] ?? [];
    return {
      issuer,
      client_id: client.id,
      name,
      domain: client.domain,
      by_address: byAddress,
      required,
      assistants,
      people: Number(people),
      refusal,
    };
  }

  #keep(declared: Declared): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO sf_org_config (k, v) VALUES ('company', ?)",
      JSON.stringify(declared),
    );
  }

  /** Makes one change. `secret` keeps the one of the application, or forgets it. */
  async change(
    change: Exclude<CompanyChange, { do: "directory" }>,
    outside: Outside,
    ownDomains: readonly string[],
    secret: (value: string | null) => Promise<unknown>,
  ): Promise<void> {
    if (change.do === "remove") {
      // The links stay: the same service, declared again, knows its people.
      this.sql.exec("DELETE FROM sf_org_config WHERE k = 'company'");
      await secret(null);
      return;
    }
    const before = this.declared();
    if (change.do === "require") {
      if (before === null)
        throw new CompanyError("This Organization has no company sign-in to require.");
      this.#keep({ ...before, required: change.on });
      return;
    }
    if (change.do === "assistants") {
      if (before === null)
        throw new CompanyError("Set your company's sign-in first: it says who approves.");
      this.#keep({ ...before, assistants: change.on });
      return;
    }
    const { issuer, client_id: id, domain = null } = change;
    const url = URL.canParse(issuer) ? new URL(issuer) : null;
    if (url === null || url.username !== "" || url.search !== "" || url.hash !== "")
      throw new CompanyError("Give the whole address of the issuer, https://...");
    const isPrivate = (address: string) =>
      refusedHost(new URL(address), { development: false, anyPort: true, ownDomains }) !== null;
    if (isPrivate(issuer))
      throw new CompanyError("The issuer has an https address with a public name.");
    const refused = refusedIssuer(issuer, domain);
    if (refused !== null) throw new CompanyError(refused);
    const service = await discover(outside, issuer);
    if ("refused" in service) throw new CompanyError(service.refused);
    if ([service.authorize, service.token, service.keys].some((address) => isPrivate(address)))
      throw new CompanyError("This service names addresses that are not public https ones.");
    await secret(change.client_secret);
    this.#keep({
      client: { service, id, domain },
      name: change.name ?? companyName(issuer) ?? "your company account",
      byAddress: change.by_address,
      required: before?.required ?? false,
      // Said of the service that was declared then.
      assistants: before?.client.service.issuer === issuer && (before.assistants ?? false),
      refusal: null,
    });
  }

  /** Keeps why nobody was signed in, for the owner: a person can only tell them. */
  note(refusal: CompanyTrouble | null): void {
    const declared = this.declared();
    if (declared !== null && (refusal ?? declared.refusal) !== null)
      this.#keep({ ...declared, refusal });
  }

  /** The member an account is, once linked. */
  personOf(issuer: string, subject: string): string | null {
    const row = this.#rows(
      "SELECT person FROM sf_company_link WHERE issuer = ? AND subject = ?",
      issuer,
      subject,
    )[0];
    return row === undefined ? null : String(row[0]);
  }

  /** Whether another account of this service is already this member. */
  taken(issuer: string, person: string): boolean {
    const query = "SELECT 1 FROM sf_company_link WHERE issuer = ? AND person = ?";
    return this.#rows(query, issuer, person).length > 0;
  }

  /** From now on this account is this member, and no other of the service is. */
  link(issuer: string, subject: string, person: string, now: number): void {
    this.sql.exec("DELETE FROM sf_company_link WHERE issuer = ? AND person = ?", issuer, person);
    this.sql.exec(
      "INSERT INTO sf_company_link (issuer, subject, person, created) VALUES (?, ?, ?, ?)",
      issuer,
      subject,
      person,
      now,
    );
  }
}
