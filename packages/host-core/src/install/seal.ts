/**
 * Checks a bundle's seals against a trust root, offline (C9, « Vérifier une version à
 * l'installation »): the same rules as sf-install's `seal::verify`, case for case
 * (`fixtures/install/seal-parity.json`, read by both). The order is C9's: the bundle is not
 * revoked, each recognized seal signs its digest, its key is not revoked and valid now, the
 * distribution may run here, `signedFor` is this organization, and every `system.*` or
 * `feature.*` permission has its Clearance.
 *
 * A seal is recognized when its key is an authority of the root (`publicKey.hint` names it).
 * Seals by short-lived certificate wait for the X.509 profile of the Identity authority: until
 * then they are reported as not checkable (SF6004), never taken as good.
 */
import {
  IN_TOTO_PAYLOAD_TYPE,
  ReleaseStatementSchema,
  SignatureEnvelopeSchema,
  type ReleaseStatement,
} from "@stackforge/contracts/bundle";
import {
  ClearanceSchema,
  PartnerApprovalSchema,
  clearanceProblems,
  isReservedAppId,
  partnerApprovalProblems,
  preAuthEncoding,
  type Clearance,
  type TrustLevel,
  type TrustEnvelope,
  type TrustRoot,
} from "@stackforge/contracts/trust";

import { canonicalJson } from "../canonical.ts";

/** What the server trusts, and where it stands. */
export interface SealPolicy {
  root: TrustRoot;
  /** Revoked things as `<kind>:<subject>` (`bundle:sha256:…`, `authority:moreau-root`). */
  revoked: ReadonlySet<string>;
  /** The organization this server belongs to (its handle). */
  organization: string;
  /** Turned on by the organization's owner: development and unverified bundles may run. */
  developerMode: boolean;
  /** Set by an admin: only Official and Partner versions install (SF6020). Off by default. */
  onlyTrusted?: boolean;
  /**
   * Set by an admin: only versions Forgeron Cloud's build worker made install (SF6033). A bundle
   * a developer built and Forgeron counter-signed, or one with no seal, is refused.
   */
  officialBuildsOnly?: boolean;
}

export type Distribution = "internal" | "catalog" | "development" | "unverified";

/** A release whose seals passed. */
export interface Sealed {
  /** Official, Partner or Developer (C9). */
  level: TrustLevel;
  /** SF6017 or SF6018 when a Partner approval did not apply: shown, never a refusal. */
  levelNote: "SF6017" | "SF6018" | null;
  distribution: Distribution;
  /** The authorities whose seals were recognized, by id. */
  sealedBy: string[];
  /** RFC 3339, for a development release. */
  expiresAt: string | null;
}

/** What the bundle asks of the server, from its manifest. */
export interface Asks {
  appId: string;
  version: string;
  permissions: readonly string[];
}

/** Why an install was refused: a C7 or C9 code and a sentence. */
export interface InstallRefusal {
  code: string;
  message: string;
}

export type SealCheck = ({ ok: true } & Sealed) | ({ ok: false } & InstallRefusal);

const refuse = (code: string, message: string): SealCheck => ({ ok: false, code, message });

interface Authority {
  id: string;
  role: string;
  owner?: string;
  spki: string;
  validFrom: string;
  validUntil?: string;
}

const authoritiesOf = (root: TrustRoot): Authority[] =>
  root.authorities.map((a) => ({
    id: a.id,
    role: a.role,
    ...("owner" in a ? { owner: a.owner } : {}),
    spki: a.key.spki,
    validFrom: a.validFrom,
    ...(a.validUntil === undefined ? {} : { validUntil: a.validUntil }),
  }));

/** The authority roles that may make a seal of each role (C9). */
function maySeal(role: string, authority: Authority, organization: string): boolean {
  if (role === "publisher")
    return (
      authority.role === "identity-ca" ||
      authority.role === "official" ||
      (authority.role === "organization" && authority.owner === organization)
    );
  if (role === "build") return authority.role === "release-ca" || authority.role === "official";
  return role === "review" && authority.role === "review";
}

const inWindow = (a: Authority, now: string): boolean =>
  Date.parse(a.validFrom) <= Date.parse(now) &&
  (a.validUntil === undefined || Date.parse(now) < Date.parse(a.validUntil));

function base64(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function verifyEd25519(
  spki: string,
  message: Uint8Array<ArrayBuffer>,
  sig: string,
): Promise<boolean> {
  const der = base64(spki);
  const signature = base64(sig);
  if (!der || !signature || signature.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey("spki", der, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message);
  } catch {
    return false;
  }
}

/** The owner prefix of Forgeron's system apps (Administration, Your account). */
const SYSTEM_OWNER = "forgeron.";

const exceptional = (permission: string): boolean =>
  permission.startsWith("system.") || permission.startsWith("feature.");

const onlyTrustedRefusal = (asks: Asks): SealCheck =>
  refuse(
    "SF6020",
    `This organization accepts only Official and Partner apps: ${asks.appId} is a Developer app.`,
  );

const officialBuildsRefusal = (asks: Asks): SealCheck =>
  refuse(
    "SF6033",
    `This organization accepts only apps built by Forgeron Cloud: ${asks.appId} was not.`,
  );

function unverified(asks: Asks, policy: SealPolicy): SealCheck {
  if (policy.officialBuildsOnly) return officialBuildsRefusal(asks);
  if (policy.onlyTrusted) return onlyTrustedRefusal(asks);
  if (!policy.developerMode) return refuse("SF6002", "The bundle has no seal this server trusts.");
  const p = asks.permissions.find(exceptional);
  if (p !== undefined)
    return refuse(
      "SF6006",
      `An unverified bundle never gets \`${p}\`: no Clearance applies to it.`,
    );
  return {
    ok: true,
    level: "developer",
    levelNote: null,
    distribution: "unverified",
    sealedBy: [],
    expiresAt: null,
  };
}

const CLEARANCE_TYPE = "application/vnd.stackforge.clearance+json";

/**
 * Checks the seals of a bundle whose digest is `digest` (`sha256:…`). `signature` is the
 * content of signature.json, `null` when the bundle has none; `clearances` come with the install
 * package; `now` is RFC 3339.
 */
export async function verifySeals(
  digest: string,
  signature: Uint8Array | null,
  asks: Asks,
  clearances: readonly TrustEnvelope[],
  policy: SealPolicy,
  now: string,
): Promise<SealCheck> {
  if (policy.revoked.has(`bundle:${digest}`)) return refuse("SF6005", "This bundle was revoked.");
  if (signature === null) return reservedPrefix(asks, policy, false) ?? unverified(asks, policy);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(signature));
  } catch {
    parsed = undefined;
  }
  const envelope = SignatureEnvelopeSchema.safeParse(parsed);
  if (!envelope.success)
    return refuse("SF6003", "signature.json does not hold a valid signature envelope.");
  if (envelope.data.subject !== digest)
    return refuse("SF6003", "signature.json signs another bundle than this one.");
  const hex = digest.replace(/^sha256:/, "");
  const all = authoritiesOf(policy.root);
  const sealedBy: string[] = [];
  let release: ReleaseStatement | null = null;
  let certificates = 0;
  const outsideWindow: string[] = [];
  for (const entry of envelope.data.signatures) {
    const material = entry.verificationMaterial;
    if (!("publicKey" in material)) {
      certificates += 1;
      continue;
    }
    const authority = all.find((a) => a.id === material.publicKey.hint);
    if (!authority || !maySeal(entry.role, authority, policy.organization)) continue;
    const payload = base64(entry.dsseEnvelope.payload);
    if (!payload) return refuse("SF6003", "A seal's payload is not base64.");
    const sig = entry.dsseEnvelope.signatures[0]?.sig ?? "";
    const message = preAuthEncoding(IN_TOTO_PAYLOAD_TYPE, payload);
    if (!(await verifyEd25519(authority.spki, message, sig)))
      return refuse("SF6003", "A seal does not match the bundle.");
    if (policy.revoked.has(`authority:${authority.id}`))
      return refuse("SF6005", `The key \`${authority.id}\` that sealed this bundle was revoked.`);
    if (!inWindow(authority, now)) {
      outsideWindow.push(authority.id);
      continue;
    }
    if (entry.role === "review") {
      sealedBy.push(authority.id);
      continue;
    }
    let statement: ReleaseStatement;
    try {
      statement = ReleaseStatementSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
    } catch {
      return refuse("SF6003", "A seal does not hold a release statement.");
    }
    if (statement.subject[0]?.digest.sha256 !== hex)
      return refuse("SF6003", "A seal's statement names another bundle.");
    if (release && canonicalJson(release.predicate) !== canonicalJson(statement.predicate))
      return refuse("SF6003", "Two seals of this bundle say different things about the release.");
    release ??= statement;
    sealedBy.push(authority.id);
  }
  if (!release) {
    if (outsideWindow.length > 0)
      return refuse("SF6004", "The key behind the seal is not valid at this date.");
    if (certificates > 0 && !policy.developerMode)
      return refuse(
        "SF6004",
        "The bundle is sealed by certificate, which this server cannot check yet: seal it with a key of its trust root (`deploy --seal-with`).",
      );
    return reservedPrefix(asks, policy, false) ?? unverified(asks, policy);
  }
  const predicate = release.predicate;
  if (policy.officialBuildsOnly && predicate.signer.via !== "build-worker")
    return officialBuildsRefusal(asks);
  if (predicate.app.id !== asks.appId || predicate.app.version !== asks.version)
    return refuse(
      "SF6003",
      `The seal is for ${predicate.app.id} ${predicate.app.version}, the bundle is ${asks.appId} ${asks.version}.`,
    );
  const expiresAt = predicate.expiresAt ?? null;
  if (predicate.distribution === "development") {
    if (!policy.developerMode)
      return refuse(
        "SF7009",
        "A development version installs only once the organization's owner turned developer mode on.",
      );
    if (expiresAt === null || Date.parse(expiresAt) <= Date.parse(now))
      return refuse("SF6009", "The development version has expired.");
  }
  if (predicate.signedFor !== undefined && predicate.signedFor !== policy.organization)
    return refuse(
      "SF6008",
      `The release was sealed for the organization \`${predicate.signedFor}\`, this server is \`${policy.organization}\`.`,
    );
  const cleared = await checkClearances(asks, predicate.signedFor, clearances, policy, now, all);
  if (cleared) return cleared;
  const official = sealedBy.some((id) =>
    all.some((a) => a.id === id && a.role === "official" && inWindow(a, now)),
  );
  const reserved = reservedPrefix(asks, policy, official);
  if (reserved) return reserved;
  const { level, levelNote } = official
    ? { level: "official" as const, levelNote: null }
    : await partnerLevel(asks, predicate.signer.identity, clearances, policy, now, all);
  if (policy.onlyTrusted && level === "developer") return onlyTrustedRefusal(asks);
  return {
    ok: true,
    level,
    levelNote,
    distribution: predicate.distribution,
    sealedBy,
    expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString().replace(".000Z", "Z"),
  };
}

/**
 * The `forgeron.` identifiers belong to Official apps (SF6019). The rule applies once the
 * server's root lists an `official` authority, i.e. on Forgeron's own root: a self-hosted root
 * has none, and keeps its system apps as before.
 */
function reservedPrefix(asks: Asks, policy: SealPolicy, official: boolean): SealCheck | null {
  if (official || !isReservedAppId(asks.appId)) return null;
  if (!policy.root.authorities.some((a) => a.role === "official")) return null;
  return refuse(
    "SF6019",
    `\`${asks.appId}\` is in the forgeron. namespace, which only Official apps use.`,
  );
}

const PARTNER_TYPE = "application/vnd.stackforge.partner-approval+json";

/**
 * Partner when a valid approval, signed by a review authority, names this app and its publisher
 * (the release's signer) and covers every permission the app asks for. An approval that does not
 * apply never blocks: the release stays Developer, with SF6017 or SF6018.
 */
async function partnerLevel(
  asks: Asks,
  publisher: string,
  envelopes: readonly TrustEnvelope[],
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<{ level: TrustLevel; levelNote: "SF6017" | "SF6018" | null }> {
  let levelNote: "SF6017" | "SF6018" | null = null;
  for (const envelope of envelopes) {
    if (envelope.payloadType !== PARTNER_TYPE) continue;
    const payload = base64(envelope.payload);
    if (!payload) continue;
    let approval;
    try {
      approval = PartnerApprovalSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
    } catch {
      continue;
    }
    if (approval.app !== asks.appId) continue;
    const message = preAuthEncoding(PARTNER_TYPE, payload);
    let signed = false;
    for (const s of envelope.signatures) {
      const a = all.find((x) => x.id === s.keyid);
      if (
        a &&
        a.role === "review" &&
        inWindow(a, now) &&
        (await verifyEd25519(a.spki, message, s.sig))
      )
        signed = true;
    }
    const problems = signed
      ? partnerApprovalProblems(
          approval,
          { app: asks.appId, publisher, permissions: asks.permissions },
          { now, revoked: policy.revoked },
        )
      : ["approval_unsigned"];
    if (problems.length === 0) return { level: "partner", levelNote: null };
    levelNote = problems.every((p) => p === "approval_above_ceiling") ? "SF6018" : "SF6017";
  }
  return { level: "developer", levelNote };
}

/** Every `system.*` or `feature.*` permission needs a Clearance signed by a review authority. */
async function checkClearances(
  asks: Asks,
  signedFor: string | undefined,
  envelopes: readonly TrustEnvelope[],
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<SealCheck | null> {
  const needed = asks.permissions.filter(exceptional);
  const first = needed[0];
  if (first === undefined) return null;
  // Phase 2 (P2-12): exceptional access is for Forgeron's own system apps only, as sf-install.
  if (!asks.appId.startsWith(SYSTEM_OWNER))
    return refuse(
      "SF6006",
      `\`${first}\` is reserved to Forgeron's system apps for now: no Clearance applies to ${asks.appId}.`,
    );
  const valid: Clearance[] = [];
  for (const envelope of envelopes) {
    if (envelope.payloadType !== CLEARANCE_TYPE) continue;
    const payload = base64(envelope.payload);
    if (!payload) continue;
    const message = preAuthEncoding(CLEARANCE_TYPE, payload);
    let signed = false;
    for (const s of envelope.signatures) {
      const a = all.find((x) => x.id === s.keyid);
      if (
        a &&
        a.role === "review" &&
        inWindow(a, now) &&
        (await verifyEd25519(a.spki, message, s.sig))
      )
        signed = true;
    }
    if (!signed) continue;
    try {
      valid.push(ClearanceSchema.parse(JSON.parse(new TextDecoder().decode(payload))));
    } catch {
      // A Clearance that does not parse grants nothing.
    }
  }
  const release = { app: { id: asks.appId, version: asks.version }, signedFor };
  for (const permission of needed) {
    let otherOrganization = false;
    const covered = valid.some((c) => {
      const problems = clearanceProblems(c, release, {
        permission,
        organization: policy.organization,
        now,
        revoked: policy.revoked,
      });
      if (problems.includes("clearance_other_organization")) otherOrganization = true;
      return problems.length === 0;
    });
    if (!covered)
      return refuse(
        otherOrganization ? "SF6007" : "SF6006",
        `The app uses \`${permission}\` without a valid Clearance.`,
      );
  }
  return null;
}
