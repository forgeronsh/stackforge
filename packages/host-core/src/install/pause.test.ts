import {
  preAuthEncoding,
  STOP_LIFT_FORMAT,
  STOP_ORDER_FORMAT,
  TRUST_PAYLOAD_TYPES,
  type StopOrder,
  type TrustEnvelope,
  type TrustRoot,
} from "@stackforge/contracts/trust";
import { beforeAll, describe, expect, it } from "vitest";

import { pauseOf, stopsOf } from "./pause.ts";
import { acceptRevocations } from "./revocations.ts";

const NOW = "2026-12-20T12:00:00Z";
const DIGEST = `sha256:${"5".repeat(64)}`;
const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

const keys = new Map<string, CryptoKey>();
let root: TrustRoot;

beforeAll(async () => {
  const authority = async (id: string, role: "revocation" | "review") => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as unknown as {
      publicKey: CryptoKey;
      privateKey: CryptoKey;
    };
    keys.set(id, pair.privateKey);
    const spki = base64((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
    return { id, role, key: { alg: "ed25519", spki }, validFrom: "2026-12-01T00:00:00Z" } as const;
  };
  const review = await authority("review-1", "review");
  root = {
    format: "stackforge.trust-root/1",
    version: 1,
    issuedAt: "2026-12-01T00:00:00Z",
    expiresAt: "2027-12-01T00:00:00Z",
    authorities: [
      await authority("revocation-1", "revocation"),
      review,
      // The same key under another role counts once.
      { ...review, id: "revocation-2", role: "revocation" },
    ],
    logs: [],
  };
  keys.set("revocation-2", keys.get("review-1")!);
});

async function sign(
  type: keyof typeof TRUST_PAYLOAD_TYPES,
  document: unknown,
  by: string[],
): Promise<TrustEnvelope> {
  const payload = new TextEncoder().encode(JSON.stringify(document));
  const payloadType = TRUST_PAYLOAD_TYPES[type];
  const message = preAuthEncoding(payloadType, payload);
  const signatures = await Promise.all(
    by.map(async (keyid) => ({
      keyid,
      sig: base64(await crypto.subtle.sign({ name: "Ed25519" }, keys.get(keyid)!, message)),
    })),
  );
  return { payloadType, payload: base64(payload), signatures };
}

const order: StopOrder = {
  format: STOP_ORDER_FORMAT,
  id: "stop_01JF0000000000000000000000",
  app: "nordlys.crm",
  versions: [{ version: "2.4.0", digest: DIGEST }],
  reason: "vulnerability",
  message: "Anyone can read the contacts.",
  issuedAt: "2026-12-20T09:00:00Z",
};
const lift = { format: STOP_LIFT_FORMAT, order: order.id, issuedAt: "2026-12-20T10:00:00Z" };
const BOTH = ["revocation-1", "review-1"];

/** What a server that held `orders` keeps of a list with these stops. */
async function take(
  stops: { order: TrustEnvelope; lift?: TrustEnvelope }[],
  orders: StopOrder[] = [],
  entries: unknown[] = [],
) {
  const list = {
    format: "stackforge.revocations/1",
    sequence: 4,
    issuedAt: "2026-12-20T11:00:00Z",
    nextUpdate: "2026-12-27T11:00:00Z",
    entries,
    stops,
  };
  const envelope = await sign("revocations", list, ["revocation-1"]);
  const accepted = await acceptRevocations(envelope, root, 3, NOW, orders);
  if (!accepted.ok) throw new Error(accepted.message);
  return {
    orders: (accepted.list.orders ?? []).map((o) => o.id),
    revoked: accepted.list.entries.flatMap((e) => (e.kind === "bundle" ? [e.subject] : [])),
  };
}

describe("a stop order", () => {
  it("counts with both signatures, and its versions no longer install", async () => {
    const stopped = { orders: [order.id], revoked: [DIGEST] };
    expect(await take([{ order: await sign("stop-order", order, BOTH) }])).toEqual(stopped);
    for (const by of [["revocation-1"], ["review-1"], ["revocation-2", "review-1"]])
      expect(await take([{ order: await sign("stop-order", order, by) }])).toEqual({
        orders: [],
        revoked: [],
      });
  });

  it("does not count once one of its keys was revoked", async () => {
    const gone = {
      kind: "authority",
      subject: "review-1",
      reason: "key-compromise",
      revokedAt: "2026-12-20T10:00:00Z",
    };
    const signed = await sign("stop-order", order, BOTH);
    expect(await take([{ order: signed }], [], [gone])).toMatchObject({ orders: [] });
  });

  it("holds when it leaves the list, until a lift with both signatures", async () => {
    expect(await take([], [order])).toEqual({ orders: [order.id], revoked: [DIGEST] });
    const signed = await sign("stop-order", order, BOTH);
    const half = await sign("stop-lift", lift, ["revocation-1"]);
    expect((await take([{ order: signed, lift: half }], [order])).orders).toEqual([order.id]);
    const whole = await sign("stop-lift", lift, BOTH);
    expect(await take([{ order: signed, lift: whole }], [order])).toEqual({
      orders: [],
      revoked: [],
    });
  });
});

describe("the pause of an app", () => {
  const live = { digest: DIGEST, sealedBy: ["release-1"] };

  it("is for the version that is live, never an Organization's own nor Administration", () => {
    const stops = (app: string, release: typeof live | null, r = root) =>
      stopsOf(app, release, [{ ...order, app }], r).length;
    expect(stops("nordlys.crm", live)).toBe(1);
    expect(stops("nordlys.crm", { ...live, digest: `sha256:${"6".repeat(64)}` })).toBe(0);
    expect(stops("nordlys.crm", null)).toBe(0);
    expect(stops("forgeron.admin", live)).toBe(0);
    const [key] = root.authorities;
    const own = { ...key!, id: "nordlys-root", role: "organization", owner: "nordlys" } as const;
    const theirs = { ...root, authorities: [...root.authorities, own] };
    expect(stops("nordlys.crm", { ...live, sealedBy: ["nordlys-root"] }, theirs)).toBe(0);
    expect(stops("nordlys.crm", { ...live, sealedBy: ["nordlys-root", "release-1"] }, theirs)).toBe(
      1,
    );
  });

  it("waits for the end of the time its owner took, except for malware", () => {
    const resumed = { [order.id]: "2026-12-23T09:00:00Z" };
    expect(pauseOf([order], {}, NOW)).toMatchObject({ active: true });
    expect(pauseOf([order], { resumed }, NOW)).toMatchObject({
      active: false,
      pause: { since: "2026-12-23T09:00:00Z" },
    });
    expect(pauseOf([order], { resumed }, "2026-12-23T09:00:00Z")).toMatchObject({ active: true });
    expect(pauseOf([{ ...order, reason: "malware" }], { resumed }, NOW)).toMatchObject({
      active: true,
    });
    const paused = { message: null, at: "2026-12-20T08:00:00Z" };
    expect(pauseOf([], { paused }, NOW)).toMatchObject({
      active: true,
      pause: { by: "organization" },
    });
    expect(pauseOf([], {}, NOW)).toBeNull();
  });
});
