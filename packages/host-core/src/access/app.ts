/**
 * Access to one app (D-049): the app declares access levels (`read`, `write`, `delete`, `admin`
 * and its own) and profiles (named sets of them); the Organization gives each subject a profile,
 * a custom set of levels, all of them, or nothing. A person may use what requires a level if one
 * of their subjects is given it. Nothing else allows, and every decision says why. The same
 * rules as sf-core::access, held to them by `fixtures/access/parity.json`.
 */
import { ADMIN_TEAM, type Subject } from "./subject.ts";

/** The levels every app has. */
export const BUILT_IN_LEVELS = ["read", "write", "delete", "admin"] as const;

export interface Profile {
  grants: string[];
  /** The profile everyone gets when the app is installed. */
  default: boolean;
}

/** What a subject is given in an app. */
export type Grant =
  | { kind: "all" }
  | { kind: "profile"; profile: string }
  | { kind: "custom"; levels: string[] }
  | { kind: "none" };

/** The grants of an app, by subject. A subject not in it is given nothing. */
export type Grants = Partial<Record<Subject, Grant>>;

/** The kind of grant that gave a level. */
export type Via = { kind: "all" } | { kind: "profile"; profile: string } | { kind: "custom" };

/** A decision and its reason: what the audit and "Who has access" show. */
export type Decision =
  | { decision: "allow"; by: { subject: Subject; via: Via }[] }
  | { decision: "deny"; missing: string };

const viaOf = (grant: Grant): Via =>
  grant.kind === "all"
    ? { kind: "all" }
    : grant.kind === "profile"
      ? { kind: "profile", profile: grant.profile }
      : { kind: "custom" };

export class AppAccess {
  /** The app's own levels, besides the built-in ones. */
  readonly levels: string[];
  /** Its profiles, sorted by name, as the canonical manifest has them. */
  readonly profiles: [string, Profile][];

  constructor(levels: string[], profiles: [string, Profile][]) {
    this.levels = levels;
    this.profiles = [...profiles].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Reads the `access` object of a manifest. */
  static fromManifest(access: unknown): AppAccess {
    const a = (typeof access === "object" && access !== null ? access : {}) as {
      levels?: Record<string, unknown>;
      profiles?: Record<string, { grants?: unknown; default?: unknown }>;
    };
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    return new AppAccess(
      Object.keys(a.levels ?? {}),
      Object.entries(a.profiles ?? {}).map(([name, p]) => [
        name,
        { grants: strings(p.grants), default: p.default === true },
      ]),
    );
  }

  /** Every level of the app: the built-in ones, then its own. */
  allLevels(): string[] {
    return [...BUILT_IN_LEVELS, ...this.levels];
  }

  /**
   * The default profile: the one marked `default`, else the one with the fewest levels (the
   * first by name on a tie). `null` when the app declares no profile.
   */
  defaultProfile(): string | null {
    const marked = this.profiles.find(([, p]) => p.default);
    if (marked) return marked[0];
    let best: [string, Profile] | null = null;
    for (const entry of this.profiles)
      if (best === null || entry[1].grants.length < best[1].grants.length) best = entry;
    return best?.[0] ?? null;
  }

  /** At install: the admin team gets every level, everyone the default profile. */
  defaultGrants(): Grants {
    const grants: Grants = { [`team:${ADMIN_TEAM}`]: { kind: "all" } };
    const profile = this.defaultProfile();
    if (profile !== null) grants.everyone = { kind: "profile", profile };
    return grants;
  }

  /** The levels a grant gives. A profile the app no longer declares gives nothing. */
  levelsOfGrant(grant: Grant): string[] {
    switch (grant.kind) {
      case "all":
        return this.allLevels();
      case "profile":
        return this.profiles.find(([n]) => n === grant.profile)?.[1].grants ?? [];
      case "custom":
        return grant.levels;
      case "none":
        return [];
    }
  }

  /**
   * The levels a person holds, all their subjects together, sorted: what the front door passes
   * to the app (`ctx.person.levels`). It never decides a call: {@link AppAccess.decide} does.
   */
  levelsOf(subjects: Subject[], grants: Grants): string[] {
    const held = new Set<string>();
    for (const subject of subjects) {
      const grant = grants[subject];
      if (grant) for (const level of this.levelsOfGrant(grant)) held.add(level);
    }
    return [...held].sort();
  }

  /** Whether these subjects may use what requires `level`, and why. Default deny. */
  decide(subjects: Subject[], grants: Grants, level: string): Decision {
    const by: { subject: Subject; via: Via }[] = [];
    for (const subject of subjects) {
      const grant = grants[subject];
      if (grant && this.levelsOfGrant(grant).includes(level))
        by.push({ subject, via: viaOf(grant) });
    }
    return by.length === 0 ? { decision: "deny", missing: level } : { decision: "allow", by };
  }
}
