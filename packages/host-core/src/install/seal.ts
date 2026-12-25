/**
 * Checks a bundle's seals against a trust root, offline (C9, « Vérifier une version à
 * l'installation »): the same rules as sf-install's `seal::verify`, case for case
 * (`fixtures/install/seal-parity.json`, read by both).
 *
 * A developer signs, Forgeron says who they are, as with Apple's Developer ID:
 *
 * - the developer's seal (role `publisher`), by their device's key, with the Identity certificate
 *   the root's `identity-ca` issued. They must be the app owner's, and vouched for by the
 *   organization the version is for: a Countersign, listed in their certificate or carried with
 *   the package;
 * - Forgeron's (role `build`), by a `release-ca`: it built the bundle (`signer.via` says
 *   `build-worker`), or only checked and dated it. Its `builtAt` is the time the developer's
 *   certificate had to be valid at; without it, the certificate must be valid now.
 *
 * The developer's seal is enough for everyday permissions. A version Forgeron built itself is
 * asked for by the Marketplace, by the exceptional permissions that say so (`needsForgeronBuild`)
 * and by an instance in isolation mode.
 *
 * The developer's seal is not asked of: an Official app (Forgeron made it), a version sealed by
 * an organization's own key in its own root (self-hosting), and a bundle a service key sent
 * (Forgeron knows the key's owner).
 */
import {
  IN_TOTO_PAYLOAD_TYPE,
  ReleaseStatementSchema,
  SignatureEnvelopeSchema,
  type ReleaseStatement,
} from "@stackforge/contracts/bundle";
import { isExceptional, needsForgeronBuild } from "@stackforge/contracts/manifest";
import {
  ClearanceSchema,
  CountersignSchema,
  PartnerApprovalSchema,
  clearanceProblems,
  countersignProblems,
  isReservedAppId,
  partnerApprovalProblems,
  preAuthEncoding,
  ed25519Spki,
  readIdentityCertificate,
  revokedUnder,
  verifyIdentityCertificate,
  type Clearance,
  type ClearedRelease,
  type Identity,
  type TrustLevel,
  type TrustEnvelope,
  type TrustRoot,
} from "@stackforge/contracts/trust";

import { toBase64 } from "../bytes.ts";
import { canonicalJson } from "../canonical.ts";

/** What the server trusts, and where it stands. */
export interface SealPolicy {
  root: TrustRoot;
  /** Revoked things as `<kind>:<subject>` (`bundle:sha256:…`, `authority:moreau-root`). */
  revoked: ReadonlySet<string>;
  /** Since when a stolen key was in other hands: a version proven older is still good. */
  stolenSince?: ReadonlyMap<string, string> | undefined;
  /** The organization this server belongs to (its handle). */
  organization: string;
  /** Which of its instances this server is (`inst_…`), when it knows. */
  instance?: string | undefined;
  /** Turned on by the organization's owner: development and unverified bundles may run. */
  developerMode: boolean;
  /** Set by an admin: only Official and Partner versions install (SF6020). Off by default. */
  onlyTrusted?: boolean;
  /**
   * Set by an admin: only versions Forgeron Cloud's build worker made install (SF6033). A bundle
   * a developer built, whether or not Forgeron sealed it too, is refused.
   */
  officialBuildsOnly?: boolean;
  /**
   * Isolation mode, set by an admin (SF6038): only versions Forgeron built install, never a
   * development or an unsigned one, and an exceptional permission only when it is listed here.
   * Official apps are not concerned. Absent: off.
   */
  isolation?: readonly string[] | undefined;
}

export type Distribution = "internal" | "catalog" | "development" | "unverified";

/** A person, as their device's Identity certificate names them. */
export interface Publisher {
  account: string;
  handle: string;
  device: string;
}

/** The Partner approval a release shows its level by. */
export interface PartnerGrant {
  approval: string;
  /** The review authority that signed it. */
  by: string;
  /** RFC 3339. */
  expiresAt: string;
}

/** What a server keeps of the seals of a version it took: enough to check it again later. */
export interface SealedRelease {
  digest: string;
  version: string;
  distribution: Distribution;
  sealedBy: string[];
  /** Whose app it is ({@link Sealed.developer}); absent too in versions kept from before it was. */
  developer?: string;
  /** Official, Partner or Developer (C9). Versions kept before the levels existed read as Developer. */
  trustLevel?: TrustLevel;
  /** SF6017 or SF6018 when a Partner approval did not apply. */
  trustNote?: "SF6017" | "SF6018";
  /** What it stands on, as revocations name it; absent in versions kept from before. */
  relies?: string[];
  /** The Partner approval behind its level. */
  partner?: PartnerGrant;
  expiresAt: string | null;
  /** When Forgeron built or dated it, from its own seal. */
  builtAt?: string;
}

/** A release whose seals passed. */
export interface Sealed {
  /** Official, Partner or Developer (C9). */
  level: TrustLevel;
  /** SF6017 or SF6018 when a Partner approval did not apply: shown, never a refusal. */
  levelNote: "SF6017" | "SF6018" | null;
  distribution: Distribution;
  /** The authorities whose seals were recognized, by id. */
  sealedBy: string[];
  /** The developer whose device sealed it, when their Identity certificate proves it. */
  publisher: Publisher | null;
  /**
   * Whose app it is, so that another one that takes its identifier is told apart: `official`,
   * `organization:<handle>` or `person:<account>`. Absent when no seal proves it (a bundle nobody
   * sealed, or one of a person that a service key sent).
   */
  developer?: string;
  /**
   * What the release stands on, as revocations name it (`<kind>:<subject>`): the bundle, the
   * authorities, the certificate, the device, the Clearances. One of them revoked, and it no
   * longer installs, nor comes back (SF6005).
   */
  relies: string[];
  /** The Partner approval behind the level: it ends, or is revoked, without the release. */
  partner: PartnerGrant | null;
  /** RFC 3339, for a development release. */
  expiresAt: string | null;
  /** When Forgeron built or dated it, from its own seal. */
  builtAt?: string;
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

const onlyTrustedRefusal = (asks: Asks): SealCheck =>
  refuse(
    "SF6020",
    `This organization accepts only Official and Partner apps: ${asks.appId} is a Developer app.`,
  );

const unknownCertificate = (): SealCheck =>
  refuse(
    "SF6004",
    "The certificate behind the seal has expired, or this server's trust root does not know who issued it.",
  );

const officialBuildsRefusal = (asks: Asks): SealCheck =>
  refuse(
    "SF6033",
    `This organization accepts only apps built by Forgeron Cloud: ${asks.appId} was not.`,
  );

const isolationRefusal = (why: string): SealCheck =>
  refuse("SF6038", `This instance is in isolation mode: ${why}`);

/** What isolation mode refuses of a version Forgeron did not make as an Official one. */
function isolated(asks: Asks, forgeronBuilt: boolean, policy: SealPolicy): SealCheck | null {
  const { isolation } = policy;
  if (isolation === undefined) return null;
  if (!forgeronBuilt)
    return isolationRefusal(`Forgeron Cloud did not build ${asks.appId} ${asks.version}.`);
  const closed = asks.permissions.find((p) => isExceptional(p) && !isolation.includes(p));
  return closed === undefined ? null : isolationRefusal(`it does not open \`${closed}\`.`);
}

function unverified(digest: string, asks: Asks, policy: SealPolicy): SealCheck {
  const closed = isolated(asks, false, policy);
  if (closed) return closed;
  if (policy.officialBuildsOnly) return officialBuildsRefusal(asks);
  if (policy.onlyTrusted) return onlyTrustedRefusal(asks);
  if (!policy.developerMode) return refuse("SF6002", "The bundle has no seal this server trusts.");
  const p = asks.permissions.find(isExceptional);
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
    publisher: null,
    relies: [`bundle:${digest}`],
    partner: null,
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
  if (signature === null)
    return reservedPrefix(asks, policy, false) ?? unverified(digest, asks, policy);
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
  let publisher: Publisher | null = null;
  let memberships: Identity["organizations"] = [];
  let builtAt: string | undefined;
  const relies = new Set([`bundle:${digest}`]);
  const outsideWindow: string[] = [];
  // Forgeron's seal first: it says when the developer's certificate had to be valid.
  const entries = envelope.data.signatures;
  const certified = (e: (typeof entries)[number]) => "certificate" in e.verificationMaterial;
  for (const entry of [...entries.filter((e) => !certified(e)), ...entries.filter(certified)]) {
    const material = entry.verificationMaterial;
    const seal =
      "publicKey" in material
        ? authoritySeal(
            entry.role,
            all.find((a) => a.id === material.publicKey.hint),
            policy,
          )
        : await certificateSeal(entry.role, material.certificate.rawBytes, policy.root, {
            now,
            builtAt,
          });
    if (!seal) {
      if (!("publicKey" in material)) certificates += 1;
      continue;
    }
    const payload = base64(entry.dsseEnvelope.payload);
    if (!payload) return refuse("SF6003", "A seal's payload is not base64.");
    const sig = entry.dsseEnvelope.signatures[0]?.sig ?? "";
    const message = preAuthEncoding(IN_TOTO_PAYLOAD_TYPE, payload);
    if (!(await verifyEd25519(seal.spki, message, sig)))
      return refuse("SF6003", "A seal does not match the bundle.");
    const gone = revokedUnder(seal.relies, policy, { builtAt });
    if (gone !== undefined) return revokedRefusal(gone);
    if (seal.authority && !inWindow(seal.authority, now)) {
      outsideWindow.push(seal.authority.id);
      continue;
    }
    if (entry.role === "review") {
      if (seal.authority) sealedBy.push(seal.authority.id);
      for (const r of seal.relies) relies.add(r);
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
    for (const r of seal.relies) relies.add(r);
    if (seal.authority) {
      sealedBy.push(seal.authority.id);
      if (seal.authority.role === "release-ca") builtAt = statement.predicate.builtAt;
    }
    if (seal.publisher) {
      if (publisher && publisher.account !== seal.publisher.account)
        return refuse("SF6003", "Two developers sealed this bundle as its publisher.");
      publisher = seal.publisher;
      memberships = seal.organizations;
    }
  }
  if (!release) {
    if (outsideWindow.length > 0)
      return refuse("SF6004", "The key behind the seal is not valid at this date.");
    if (certificates > 0 && !policy.developerMode) return unknownCertificate();
    return reservedPrefix(asks, policy, false) ?? unverified(digest, asks, policy);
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
  const sealedWith = (role: string) =>
    sealedBy.some((id) => all.some((a) => a.id === id && a.role === role));
  const built = sealedWith("release-ca");
  const official = sealedWith("official");
  // Forgeron made it: its build worker did, or it is one of its own apps.
  const forgeronBuilt = official || (built && predicate.signer.via === "build-worker");
  const closed = official ? null : isolated(asks, forgeronBuilt, policy);
  if (closed) return closed;
  // An Official app and an organization's own key stand without a developer.
  const needsDeveloper = !official && !sealedWith("organization");
  if (needsDeveloper && publisher === null && !mayLackDeveloper(asks, predicate)) {
    if (certificates > 0) return unknownCertificate();
    if (!policy.developerMode)
      return refuse(
        "SF6036",
        `Forgeron sealed ${asks.appId} ${asks.version}, but its developer did not: deploy or publish it again.`,
      );
    return reservedPrefix(asks, policy, false) ?? unverified(digest, asks, policy);
  }
  if (
    needsDeveloper &&
    publisher !== null &&
    !built &&
    predicate.signer.identity !== publisher.account
  )
    return refuse("SF6003", "The seal names another developer than its certificate.");
  if (!forgeronBuilt && !isReservedAppId(asks.appId)) {
    const why = buildNeededFor(asks, predicate);
    if (why !== null)
      return refuse(
        "SF6037",
        `${why}: Forgeron Cloud has to build ${asks.appId} ${asks.version} itself.`,
      );
  }
  if (predicate.distribution === "development") {
    if (!policy.developerMode)
      return refuse(
        "SF7009",
        "A development version installs only once the organization's owner turned developer mode on.",
      );
    if (expiresAt === null || Date.parse(expiresAt) <= Date.parse(now))
      return refuse("SF6009", "The development version has expired.");
    if (Date.parse(expiresAt) - Date.parse(now) > DEVELOPMENT_MS + CLOCK_MS)
      return refuse("SF6009", "A development version lasts 7 days at most.");
    const never = asks.permissions.find(isExceptional);
    if (never !== undefined)
      return refuse("SF6006", `A development version never gets \`${never}\`.`);
  }
  if (predicate.signedFor !== undefined && predicate.signedFor !== policy.organization)
    return refuse(
      "SF6008",
      `The release was sealed for the organization \`${predicate.signedFor}\`, this server is \`${policy.organization}\`.`,
    );
  if (needsDeveloper && publisher !== null) {
    const member = { publisher, memberships, envelopes: clearances };
    const stranger = await developerRefusal(asks, predicate, member, policy, now, all);
    if (stranger) return stranger;
  }
  const cited = { ...predicate, account: publisher?.account };
  const cleared = await checkClearances(asks, cited, clearances, policy, now, all);
  if ("ok" in cleared) return cleared;
  for (const r of cleared.relies) relies.add(r);
  const reserved = reservedPrefix(asks, policy, official);
  if (reserved) return reserved;
  // Who published it, for a Partner approval: the account a certificate proves, the identity an
  // authority of the root vouches for, or, on a release Forgeron built or counter-signed, the
  // owner of the app's identifier.
  const isPublisher = (account: string, handle: string): boolean =>
    publisher?.account === account ||
    predicate.signer.identity === account ||
    (built && predicate.owner.handle === handle);
  const { level, levelNote, partner } = official
    ? { level: "official" as const, levelNote: null, partner: null }
    : await partnerLevel(asks, isPublisher, clearances, policy, now, all);
  if (policy.onlyTrusted && level === "developer") return onlyTrustedRefusal(asks);
  return {
    ok: true,
    level,
    levelNote,
    distribution: predicate.distribution,
    sealedBy,
    publisher,
    ...developerOf(predicate.owner, official, publisher),
    relies: [...relies].sort(),
    partner,
    expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString().replace(".000Z", "Z"),
    ...(builtAt === undefined ? {} : { builtAt }),
  };
}

function developerOf(
  owner: ReleaseStatement["predicate"]["owner"],
  official: boolean,
  publisher: Publisher | null,
): { developer?: string } {
  if (official) return { developer: "official" };
  if (owner.kind === "organization") return { developer: `organization:${owner.handle}` };
  return publisher === null ? {} : { developer: `person:${publisher.account}` };
}

/** What makes a seal good: the key, who it is, and what revoking takes it down. */
interface SealKey {
  spki: string;
  authority: Authority | null;
  publisher: Publisher | null;
  /** The organizations that vouch for the publisher, as their certificate lists them. */
  organizations: Identity["organizations"];
  relies: string[];
}

/** A seal by a key of the root; `null` when that key may not make a seal of this role. */
function authoritySeal(
  role: string,
  authority: Authority | undefined,
  policy: SealPolicy,
): SealKey | null {
  if (!authority || !maySeal(role, authority, policy.organization)) return null;
  return {
    spki: authority.spki,
    authority,
    publisher: null,
    organizations: [],
    relies: [`authority:${authority.id}`],
  };
}

/** How long after Forgeron's own time a developer may still seal the bundle. */
const SEAL_WITHIN_MS = 60 * 60 * 1000;

/**
 * A publisher's seal by an Identity certificate: `null` when the certificate is not one the
 * root's `identity-ca` issued to a person's device, valid now or when Forgeron built the bundle
 * (`builtAt`, and the hour that follows, for a certificate issued to seal it).
 */
async function certificateSeal(
  role: string,
  rawBytes: string,
  root: TrustRoot,
  { now, builtAt }: { now: string; builtAt: string | undefined },
): Promise<SealKey | null> {
  const der = base64(rawBytes);
  if (role !== "publisher" || !der) return null;
  let checked = await verifyIdentityCertificate(der, root, now);
  if (!checked.ok && checked.problem === "not_valid_now" && builtAt !== undefined) {
    const from = Date.parse(readIdentityCertificate(der)?.notBefore ?? "");
    const at = Math.max(from, Date.parse(builtAt));
    if (at <= Date.parse(now) && at <= Date.parse(builtAt) + SEAL_WITHIN_MS)
      checked = await verifyIdentityCertificate(der, root, new Date(at).toISOString());
  }
  if (!checked.ok || checked.certificate.identity.subject.kind !== "person") return null;
  const { certificate } = checked;
  const { account, handle, device } = checked.certificate.identity.subject;
  return {
    spki: toBase64(ed25519Spki(certificate.publicKey)),
    authority: null,
    publisher: { account, handle, device: device.id },
    organizations: certificate.identity.organizations,
    relies: [
      `authority:${certificate.issuer}`,
      `device:${device.id}`,
      `identity-certificate:${certificate.serial}`,
    ],
  };
}

const REVOKED_WORDS: Record<string, string> = {
  authority: "key",
  bundle: "bundle",
  clearance: "Clearance",
  device: "device",
  "identity-certificate": "certificate",
  "partner-approval": "Partner approval",
};

/** The refusal of a release that stands on `revoked` (`<kind>:<subject>`). */
export function revokedRefusal(revoked: string): { ok: false } & InstallRefusal {
  const at = revoked.indexOf(":");
  const kind = revoked.slice(0, at);
  return {
    ok: false,
    code: "SF6005",
    message:
      kind === "bundle"
        ? "This bundle was revoked."
        : `The ${REVOKED_WORDS[kind] ?? kind} \`${revoked.slice(at + 1)}\` behind this bundle was revoked.`,
  };
}

/** The longest a development version lasts (C9), and how far clocks may be apart. */
const DEVELOPMENT_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_MS = 5 * 60 * 1000;

/**
 * Whether Forgeron's seal is enough without the developer's: Forgeron's own apps, on a root from
 * before the official key (`reservedPrefix` refuses them on a later one), and a bundle a service
 * key sent, since a CI job has no Identity certificate yet.
 */
const mayLackDeveloper = (asks: Asks, predicate: ReleaseStatement["predicate"]): boolean =>
  isReservedAppId(asks.appId) || predicate.signer.via === "service-key";

/** Who sealed a release as its developer, and what says who they act for. */
interface Member {
  publisher: Publisher;
  memberships: Identity["organizations"];
  /** The signed documents that came with the package. */
  envelopes: readonly TrustEnvelope[];
}

/** Why this developer may not publish the app, or not for this organization; or `null`. */
async function developerRefusal(
  asks: Asks,
  predicate: ReleaseStatement["predicate"],
  member: Member,
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<SealCheck | null> {
  const { owner, signedFor } = predicate;
  const { handle } = member.publisher;
  if (asks.appId.split(".")[0] !== owner.handle)
    return refuse("SF6003", `The seal says ${asks.appId} belongs to ${owner.handle}.`);
  const owns =
    owner.kind === "person"
      ? owner.handle === handle
      : await vouchedFor(owner.handle, member, policy, now, all);
  if (!owns)
    return refuse("SF6008", `Nothing says @${handle} may publish the apps of ${owner.handle}.`);
  if (signedFor !== undefined && !(await vouchedFor(signedFor, member, policy, now, all)))
    return refuse("SF6008", `${signedFor} does not count @${handle} among its developers.`);
  return null;
}

const COUNTERSIGN_TYPE = "application/vnd.stackforge.countersign+json";

/**
 * Whether `organization` vouches for the developer: a Countersign listed in their certificate
 * (Forgeron checked it), or one that came with the package, signed by Forgeron's identity-ca or
 * by the organization's own key.
 */
async function vouchedFor(
  organization: string,
  { publisher, memberships, envelopes }: Member,
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<boolean> {
  if (
    memberships.some(
      (o) => o.handle === organization && !policy.revoked.has(`countersign:${o.countersign}`),
    )
  )
    return true;
  const signers = all.filter(
    (a) => a.role === "identity-ca" || (a.role === "organization" && a.owner === organization),
  );
  for (const envelope of envelopes) {
    if (envelope.payloadType !== COUNTERSIGN_TYPE) continue;
    const payload = base64(envelope.payload);
    if (!payload) continue;
    const message = preAuthEncoding(COUNTERSIGN_TYPE, payload);
    if ((await envelopeSigner(envelope, message, signers, policy, now)) === null) continue;
    try {
      const countersign = CountersignSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
      const problems = countersignProblems(countersign, {
        account: publisher.account,
        organization,
        scope: "seal-for-organization",
        now,
        revoked: policy.revoked,
      });
      if (problems.length === 0) return true;
    } catch {
      // A Countersign that does not parse vouches for nobody.
    }
  }
  return false;
}

/** Why this version has to be one Forgeron built, in a sentence's first words; or `null`. */
function buildNeededFor(asks: Asks, predicate: ReleaseStatement["predicate"]): string | null {
  // Never given to a development version: SF6006 says so.
  if (predicate.distribution === "development") return null;
  if (predicate.distribution === "catalog") return "The Marketplace asks for it";
  const permission = asks.permissions.find(needsForgeronBuild);
  return permission === undefined ? null : `\`${permission}\` asks for it`;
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
 * (see `isPublisher`) and covers every permission the app asks for. An approval that does not
 * apply never blocks: the release stays Developer, with SF6017 or SF6018.
 */
async function partnerLevel(
  asks: Asks,
  isPublisher: (account: string, handle: string) => boolean,
  envelopes: readonly TrustEnvelope[],
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<{
  level: TrustLevel;
  levelNote: "SF6017" | "SF6018" | null;
  partner: PartnerGrant | null;
}> {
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
    const by = await reviewSigner(envelope, message, policy, now, all);
    const { account, handle } = approval.publisher;
    const problems = by
      ? partnerApprovalProblems(
          approval,
          {
            app: asks.appId,
            publisher: isPublisher(account, handle) ? account : "",
            permissions: asks.permissions,
          },
          { now, revoked: policy.revoked },
        )
      : ["approval_unsigned"];
    if (by && problems.length === 0)
      return {
        level: "partner",
        levelNote: null,
        partner: { approval: approval.id, by, expiresAt: approval.expiresAt },
      };
    levelNote = problems.every((p) => p === "approval_above_ceiling") ? "SF6018" : "SF6017";
  }
  return { level: "developer", levelNote, partner: null };
}

/** The review authority of the root, valid now and not revoked, that signed `envelope`. */
const reviewSigner = (
  envelope: TrustEnvelope,
  message: Uint8Array<ArrayBuffer>,
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<string | null> =>
  envelopeSigner(
    envelope,
    message,
    all.filter((a) => a.role === "review"),
    policy,
    now,
  );

/** The one of `signers`, valid now and not revoked, that signed `envelope`. */
async function envelopeSigner(
  envelope: TrustEnvelope,
  message: Uint8Array<ArrayBuffer>,
  signers: readonly Authority[],
  policy: SealPolicy,
  now: string,
): Promise<string | null> {
  for (const s of envelope.signatures) {
    const a = signers.find((x) => x.id === s.keyid);
    if (
      a &&
      inWindow(a, now) &&
      !policy.revoked.has(`authority:${a.id}`) &&
      (await verifyEd25519(a.spki, message, s.sig))
    )
      return a.id;
  }
  return null;
}

/** Every `system.*` or `feature.*` permission needs a Clearance signed by a review authority. */
async function checkClearances(
  asks: Asks,
  release: ClearedRelease,
  envelopes: readonly TrustEnvelope[],
  policy: SealPolicy,
  now: string,
  all: Authority[],
): Promise<SealCheck | { relies: string[] }> {
  const needed = asks.permissions.filter(isExceptional);
  if (needed.length === 0) return { relies: [] };
  const valid: { clearance: Clearance; by: string }[] = [];
  const relies: string[] = [];
  for (const envelope of envelopes) {
    if (envelope.payloadType !== CLEARANCE_TYPE) continue;
    const payload = base64(envelope.payload);
    if (!payload) continue;
    const message = preAuthEncoding(CLEARANCE_TYPE, payload);
    const by = await reviewSigner(envelope, message, policy, now, all);
    if (!by) continue;
    try {
      const clearance = ClearanceSchema.parse(JSON.parse(new TextDecoder().decode(payload)));
      valid.push({ clearance, by });
    } catch {
      // A Clearance that does not parse grants nothing.
    }
  }
  for (const permission of needed) {
    let otherOrganization = false;
    const covered = valid.find(({ clearance }) => {
      const problems = clearanceProblems(clearance, release, {
        permission,
        organization: policy.organization,
        instance: policy.instance,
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
    relies.push(`clearance:${covered.clearance.id}`, `authority:${covered.by}`);
  }
  return { relies };
}
