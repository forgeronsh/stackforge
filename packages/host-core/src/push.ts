/**
 * Web Push: a notification sent to the browsers a person added, through the push service of each
 * one (Google, Mozilla, Microsoft, Apple). The message is encrypted for the browser (RFC 8291,
 * RFC 8188) and signed with the Organization's own key (RFC 8292): the service carries it without
 * reading it, and no account is needed anywhere. `push.rs` of `sf-serve` does the same;
 * `fixtures/push/` says what is expected of both.
 */

/** A browser a person added, as it subscribed. */
export interface PushTarget {
  /** Where its push service takes the messages. */
  endpoint: string;
  /** Its public key and its secret, base64url. */
  p256dh: string;
  auth: string;
}

/** The key an Organization signs its messages with, base64url: a subscription is bound to it. */
export interface PushKey {
  /** PKCS#8. */
  private: string;
  /** The uncompressed point, as `applicationServerKey` takes it. */
  public: string;
}

/** What a device shows. */
export interface PushNote {
  title: string;
  body: string | null;
  /** Where a click leads: an address of the Organization. */
  navigate: string;
  /** Takes the place of the one shown with the same tag. */
  tag: string | null;
}

/** What a push service says of one message. */
export type PushAnswer =
  | { sent: true }
  /** `gone`: the browser is no longer subscribed; `after`: not before these seconds. */
  | { sent: false; gone: boolean; retry: boolean; after: number | null; reason: string };

export interface PushRequest {
  url: string;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

/** How long a service keeps a message for a device that is off, in seconds. */
export const PUSH_TTL = 86_400;
/** The largest address of a device that is kept. */
const ENDPOINT_MAX = 1024;

const encoder = new TextEncoder();
const EC = { name: "ECDH", namedCurve: "P-256" };
const SIGNING = { name: "ECDSA", namedCurve: "P-256" };

const encode = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const decode = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

function joined(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Whether an address is one of a push service of a browser. A device gives its own, and the host
 * calls it: anything else could make the host call a machine of its network.
 */
export function isPushEndpoint(address: string): boolean {
  if (address.length > ENDPOINT_MAX || !URL.canParse(address)) return false;
  const url = new URL(address);
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "")
    return false;
  const services = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];
  return (
    url.hostname === "fcm.googleapis.com" || services.some((end) => url.hostname.endsWith(end))
  );
}

/** Whether what a browser gave can be sent to; its keys are read, not only counted. */
export async function isPushTarget({ endpoint, p256dh, auth }: PushTarget): Promise<boolean> {
  if (!isPushEndpoint(endpoint) || !/^[\w-]{87}$/.test(p256dh) || !/^[\w-]{22}$/.test(auth))
    return false;
  try {
    await crypto.subtle.importKey("raw", decode(p256dh), EC, false, []);
    return true;
  } catch {
    // Not a point of the curve.
    return false;
  }
}

/** A device by the name of its browser and system, for its person to know it in a list. */
export function deviceLabel(agent: string): string {
  const first = (names: [mark: string, name: string][]) =>
    names.find(([mark]) => agent.includes(mark))?.[1];
  const browser = first([
    ["Edg", "Edge"],
    ["OPR/", "Opera"],
    ["Firefox/", "Firefox"],
    ["FxiOS/", "Firefox"],
    ["Chrome/", "Chrome"],
    ["CriOS/", "Chrome"],
    ["Safari/", "Safari"],
    // An app of the home screen says nothing more.
    ["AppleWebKit/", "Safari"],
  ]);
  const system = first([
    ["iPhone", "iPhone"],
    ["iPad", "iPad"],
    ["Android", "Android"],
    ["CrOS", "ChromeOS"],
    ["Windows", "Windows"],
    ["Mac OS X", "Mac"],
    ["Linux", "Linux"],
  ]);
  if (browser === undefined) return system ?? "Browser";
  return system === undefined ? browser : `${browser} on ${system}`;
}

/** `CryptoKey`, which not every package that reads this file has as a type. */
type Key = Parameters<typeof crypto.subtle.exportKey>[1];
interface KeyPair {
  privateKey: Key;
  publicKey: Key;
}

export async function newPushKey(): Promise<PushKey> {
  const pair = await crypto.subtle.generateKey(SIGNING, true, ["sign", "verify"]);
  const { privateKey, publicKey } = pair as KeyPair;
  return {
    private: encode((await crypto.subtle.exportKey("pkcs8", privateKey)) as ArrayBuffer),
    public: encode((await crypto.subtle.exportKey("raw", publicKey)) as ArrayBuffer),
  };
}

/**
 * The text of a message: the declarative format (`web_push: 8030`), which Safari shows by itself
 * and the Organization's service worker reads elsewhere.
 */
export function pushText({ title, body, navigate, tag }: PushNote): string {
  return JSON.stringify({
    web_push: 8030,
    notification: {
      title,
      ...(body === null ? {} : { body }),
      navigate,
      ...(tag === null ? {} : { tag }),
    },
  });
}

/**
 * The name under which a service keeps one message only for a device that is off, the last one:
 * the same for the same tag of the same app, and it says neither.
 */
export async function pushTopic(app: string, tag: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${app}\n${tag}`));
  return encode(digest).slice(0, 32);
}

async function derived(
  salt: Uint8Array<ArrayBuffer>,
  secret: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const how = { name: "HKDF", hash: "SHA-256", salt, info };
  return new Uint8Array(await crypto.subtle.deriveBits(how, key, bytes * 8));
}

/** Encrypts a text for a device; `once` is made anew for each message, and given by the tests. */
export async function pushBody(
  { p256dh, auth }: Pick<PushTarget, "p256dh" | "auth">,
  text: string,
  once?: { salt: Uint8Array<ArrayBuffer>; pair: KeyPair },
): Promise<Uint8Array<ArrayBuffer>> {
  const theirs = decode(p256dh);
  const pair =
    once?.pair ?? ((await crypto.subtle.generateKey(EC, true, ["deriveBits"])) as KeyPair);
  const salt = once?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const ours = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  const other = await crypto.subtle.importKey("raw", theirs, EC, false, []);
  // `$public` is only the name the types of Workers give it.
  const agreement = { name: "ECDH", public: other, $public: other };
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(agreement as never, pair.privateKey, 256),
  );
  const label = (name: string) => encoder.encode(`${name}\0`);
  const secret = await derived(
    decode(auth),
    shared,
    joined(label("WebPush: info"), theirs, ours),
    32,
  );
  const key = await derived(salt, secret, label("Content-Encoding: aes128gcm"), 16);
  const iv = await derived(salt, secret, label("Content-Encoding: nonce"), 12);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
    // One record, the last (2).
    joined(encoder.encode(text), new Uint8Array([2])),
  );
  // The salt, the size of a record (4096), then our key and its length.
  return joined(salt, new Uint8Array([0, 0, 16, 0, 65]), ours, new Uint8Array(sealed));
}

/** How long a signature serves: Apple refuses one made anew more than once an hour, or past a day. */
export const PUSH_SIGNED_SECONDS = 12 * 3600;

/** Signs for the push service at `audience` (an origin); `subject` is the Organization's address. */
export async function pushSignature(
  key: PushKey,
  audience: string,
  subject: string,
  now: number,
): Promise<string> {
  const part = (value: object) => encode(encoder.encode(JSON.stringify(value)));
  const claims = { aud: audience, exp: now + PUSH_SIGNED_SECONDS, sub: subject };
  const said = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signing = await crypto.subtle.importKey("pkcs8", decode(key.private), SIGNING, false, [
    "sign",
  ]);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signing,
    encoder.encode(said),
  );
  return `vapid t=${said}.${encode(signature)}, k=${key.public}`;
}

/** The request that hands a message to the service of a device. */
export async function pushRequest(
  target: PushTarget,
  text: string,
  options: { signature: string; urgent: boolean; topic: string | null },
): Promise<PushRequest> {
  return {
    url: target.endpoint,
    headers: {
      authorization: options.signature,
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(PUSH_TTL),
      urgency: options.urgent ? "high" : "normal",
      ...(options.topic === null ? {} : { topic: options.topic }),
    },
    body: await pushBody(target, text),
  };
}

/** What an answer of a push service means. Its text is left out: it can name the device. */
export function pushAnswer(status: number, retryAfter: string | null): PushAnswer {
  if (status >= 200 && status < 300) return { sent: true };
  const seconds = Number.parseInt(retryAfter ?? "", 10);
  return {
    sent: false,
    gone: status === 404 || status === 410,
    retry: status === 408 || status === 429 || status >= 500,
    after: status === 429 ? Math.min(Math.max(seconds || 60, 1), 3600) : null,
    reason: `HTTP ${status}`,
  };
}
