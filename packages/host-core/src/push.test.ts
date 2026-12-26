import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { PUSH_SCRIPT, PUSH_WORKER } from "./push-browser.ts";
import {
  deviceLabel,
  isPushEndpoint,
  isPushTarget,
  newPushKey,
  pushAnswer,
  pushBody,
  pushRequest,
  pushSignature,
  pushText,
  pushTopic,
  type PushAnswer,
  type PushNote,
} from "./push.ts";

interface Cases {
  endpoints: { address: string; known: boolean }[];
  labels: { agent: string; label: string }[];
  texts: { note: PushNote; text: string }[];
  answers: { status: number; after: string | null; answer: PushAnswer }[];
  topics: { app: string; tag: string; topic: string }[];
}
const file = new URL("../../../fixtures/push/cases.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as Cases;

const bytes = (text: string) => Uint8Array.from(Buffer.from(text, "base64url"));

/** What a browser gives beside its public key: sixteen bytes. */
const SIXTEEN = "BTBZMqHH6r4Tts7J_aSIgg";
/** The example of RFC 8291, section 5: nobody else has these keys. */
const EXAMPLE = {
  text: "When I grow up, I want to be a watermelon",
  auth: SIXTEEN,
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  ours: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  scalar: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("a push", () => {
  it("goes only to the services of the browsers", async () => {
    for (const { address, known } of cases.endpoints)
      expect([address, isPushEndpoint(address)]).toEqual([address, known]);
    const { p256dh, auth } = EXAMPLE;
    const endpoint = "https://web.push.apple.com/abc";
    expect(await isPushTarget({ endpoint, p256dh, auth })).toBe(true);
    // 65 bytes, but no point of the curve.
    expect(await isPushTarget({ endpoint, p256dh: `B${"A".repeat(86)}`, auth })).toBe(false);
    expect(await isPushTarget({ endpoint, p256dh, auth: "short" })).toBe(false);
  });

  it("is encrypted as RFC 8291 says", async () => {
    const point = bytes(EXAMPLE.ours);
    const half = (from: number) => Buffer.from(point.slice(from, from + 32)).toString("base64url");
    const ec = { name: "ECDH", namedCurve: "P-256" };
    const jwk = { kty: "EC", crv: "P-256", x: half(1), y: half(33) };
    const pair = {
      publicKey: await crypto.subtle.importKey("jwk", jwk, ec, true, []),
      privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: EXAMPLE.scalar }, ec, true, [
        "deriveBits",
      ]),
    };
    const body = await pushBody(EXAMPLE, EXAMPLE.text, { salt: bytes(EXAMPLE.salt), pair });
    expect(Buffer.from(body).toString("base64url")).toBe(EXAMPLE.body);
  });

  it("is signed by the Organization, for one service and half a day", async () => {
    const key = await newPushKey();
    const subject = "https://moreau.forgeron.run";
    const signature = await pushSignature(key, "https://web.push.apple.com", subject, 1000);
    const found = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]{87})$/.exec(signature);
    const [, head = "", claims = "", signed = "", shown = ""] = found ?? [];
    expect(shown).toBe(key.public);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      aud: "https://web.push.apple.com",
      exp: 1000 + 43_200,
      sub: subject,
    });
    const ecdsa = { name: "ECDSA", namedCurve: "P-256" };
    const verifying = await crypto.subtle.importKey("raw", bytes(shown), ecdsa, false, ["verify"]);
    const said = new TextEncoder().encode(`${head}.${claims}`);
    const how = { name: "ECDSA", hash: "SHA-256" };
    expect(await crypto.subtle.verify(how, verifying, bytes(signed), said)).toBe(true);
  });

  it("says the same on both runtimes", async () => {
    for (const { agent, label } of cases.labels) expect(deviceLabel(agent)).toBe(label);
    for (const { note, text } of cases.texts) expect(pushText(note)).toBe(text);
    for (const { status, after, answer } of cases.answers)
      expect(pushAnswer(status, after)).toEqual(answer);
    for (const { app, tag, topic } of cases.topics) expect(await pushTopic(app, tag)).toBe(topic);
  });

  it("runs the same in the browser at every address", async () => {
    const copy = (name: string) => `../../../crates/sf-serve/src/${name}`;
    await expect(PUSH_WORKER).toMatchFileSnapshot(copy("push-worker.js"));
    await expect(PUSH_SCRIPT).toMatchFileSnapshot(copy("push-page.js"));
  });

  it("is asked for with how long it may wait, and how soon it matters", async () => {
    const target = { ...EXAMPLE, endpoint: "https://web.push.apple.com/abc" };
    const options = { signature: "vapid t=a, k=b", urgent: true, topic: "abc" };
    const { url, headers, body } = await pushRequest(target, "{}", options);
    expect(url).toBe(target.endpoint);
    expect(headers).toEqual({
      authorization: "vapid t=a, k=b",
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "high",
      topic: "abc",
    });
    expect(body.length).toBe(16 + 5 + 65 + 2 + 1 + 16);
  });
});
