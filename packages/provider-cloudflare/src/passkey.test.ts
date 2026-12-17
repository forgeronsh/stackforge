import { describe, expect, it } from "vitest";

import { create, encodeCbor, get, type Kind } from "../test/authenticator.ts";
import { decodeCbor } from "./cbor.ts";
import { derToRaw, fromBase64Url, verifyAssertion, verifyRegistration } from "./passkey.ts";

const expected = {
  challenge: "Y2hhbGxlbmdlLW9uZQ",
  origin: "https://sign-in.acme.forgeron.test",
  rpId: "sign-in.acme.forgeron.test",
};

describe("passkeys", () => {
  it.each<Kind>(["ES256", "EdDSA", "RS256"])("registers and signs in with %s", async (kind) => {
    const { passkey, response } = await create(kind, expected);
    const registered = await verifyRegistration(response, expected);
    if (!registered.ok) throw new Error(registered.reason);
    expect(registered.passkey.id).toBe(response.id);

    const next = { ...expected, challenge: "dHdv" };
    const signed = await verifyAssertion(await get(passkey, next), registered.passkey, next);
    expect(signed).toEqual({ ok: true, counter: 0 });
    // Another key's signature, or the same answer for another challenge, does not pass.
    const other = await create(kind, expected);
    const forged = await get(other.passkey, next);
    expect(
      await verifyAssertion({ ...forged, id: response.id }, registered.passkey, next),
    ).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(
      await verifyAssertion(await get(passkey, next), registered.passkey, {
        ...next,
        challenge: "b3RoZXI",
      }),
    ).toMatchObject({ ok: false, reason: "wrong_challenge" });
  });

  it("refuses another origin, another relying party, and a person not verified", async () => {
    const { response } = await create("ES256", expected);
    expect(
      await verifyRegistration(response, {
        ...expected,
        origin: "https://hello.acme.forgeron.test",
      }),
    ).toMatchObject({ ok: false, reason: "wrong_origin" });
    expect(
      await verifyRegistration(response, { ...expected, rpId: "acme.forgeron.test" }),
    ).toMatchObject({ ok: false, reason: "wrong_relying_party" });
    const lazy = await create("ES256", { ...expected, without: 0x04 });
    expect(await verifyRegistration(lazy.response, expected)).toMatchObject({
      ok: false,
      reason: "user_not_verified",
    });
    const absent = await create("ES256", { ...expected, without: 0x01 });
    expect(await verifyRegistration(absent.response, expected)).toMatchObject({
      ok: false,
      reason: "user_not_present",
    });
  });

  it("refuses a counter that goes back: a cloned authenticator", async () => {
    const { passkey, response } = await create("ES256", { ...expected, counter: 5 });
    const registered = await verifyRegistration(response, expected);
    if (!registered.ok) throw new Error(registered.reason);
    expect(registered.passkey.counter).toBe(5);
    expect(
      await verifyAssertion(
        await get(passkey, { ...expected, counter: 6 }),
        registered.passkey,
        expected,
      ),
    ).toEqual({ ok: true, counter: 6 });
    expect(
      await verifyAssertion(
        await get(passkey, { ...expected, counter: 5 }),
        { ...registered.passkey, counter: 6 },
        expected,
      ),
    ).toMatchObject({ ok: false, reason: "counter_went_back" });
  });

  it("refuses bytes that are not what they claim", async () => {
    const { response } = await create("ES256", expected);
    expect(
      await verifyRegistration(
        { ...response, response: { ...response.response, attestationObject: "!!" } },
        expected,
      ),
    ).toMatchObject({ ok: false, reason: "malformed" });
    expect(await verifyRegistration({ ...response, id: "AAAA" }, expected)).toMatchObject({
      ok: false,
      reason: "malformed",
    });
    expect(fromBase64Url("a b")).toBeNull();
    expect(derToRaw(Uint8Array.from([0x30, 0x02, 0x02, 0x00]))).toBeNull();
  });

  it("reads the CBOR of an authenticator, and nothing more", () => {
    const map = new Map<number | string, number | string>([
      [1, 2],
      ["fmt", "none"],
      [-7, 300],
    ]);
    expect(decodeCbor(encodeCbor(map)).value).toEqual(map);
    expect(() => decodeCbor(Uint8Array.from([0x9f]))).toThrow(/Indefinite/);
    expect(() => decodeCbor(Uint8Array.from([0xa2, 0x01, 0x01, 0x01, 0x02]))).toThrow(/repeats/);
    expect(() => decodeCbor(Uint8Array.from([0xc1, 0x00]))).toThrow(/tags/);
    expect(() => decodeCbor(Uint8Array.from([0x42, 0x00]))).toThrow(/too early/);
  });
});
