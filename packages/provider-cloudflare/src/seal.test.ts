/**
 * The build seal and its KMS: a SigV4 request as AWS's own SDK signs it, a KMS stand-in that
 * checks it and signs with Ed25519, and a sealed bundle that the installer's checks accept.
 */
import { describe, expect, it } from "vitest";

import { verifySeals } from "@stackforge/host-core/install";

import { sealedBundle, trustRoot } from "../test/sealed.ts";
import { awsKmsSigner, localSigner, signAwsRequest, type AwsCredentials } from "./kms.ts";
import { sealBuild } from "./seal.ts";

const credentials: AwsCredentials = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
};

/** The build key of test/sealed.ts (seed 9), PKCS #8. */
const BUILD_KEY = btoa(
  String.fromCharCode(
    ...[
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04,
      0x20,
    ],
    ...new Array<number>(32).fill(9),
  ),
);

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

describe("the build seal", () => {
  it("signs a KMS request as botocore does (SigV4)", async () => {
    // botocore 1.42.11, SigV4Auth(credentials, "kms", "eu-west-1"), at 2026-12-17T17:03:50Z.
    const headers = await signAwsRequest({
      url: "https://kms.eu-west-1.amazonaws.com/",
      region: "eu-west-1",
      service: "kms",
      credentials,
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": "TrentService.Sign",
      },
      body: '{"KeyId":"alias/forgeron-build","Message":"aGVsbG8=","MessageType":"RAW","SigningAlgorithm":"ED25519_SHA_512"}',
      at: new Date("2026-12-17T17:03:50Z"),
    });
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261217/eu-west-1/kms/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=4c874ef7d0d169c391436e3ccebfa79c9f6334b1c7ff59b11432db4a7d1a024e",
    );
  });

  it("seals a built bundle through the KMS, and the installer accepts the seal", async () => {
    const key = await localSigner("forgeron-release-test", BUILD_KEY);
    const asked: string[] = [];
    // A stand-in of AWS KMS: it checks the request's signature, then signs raw with Ed25519.
    const kms: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      const body = String(init?.body);
      const at = headers.get("x-amz-date") ?? "";
      const expected = await signAwsRequest({
        url: String(url),
        region: "eu-west-3",
        service: "kms",
        credentials,
        headers: {
          "content-type": headers.get("content-type") ?? "",
          "x-amz-target": headers.get("x-amz-target") ?? "",
        },
        body,
        at: new Date(at.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z")),
      });
      if (headers.get("authorization") !== expected.authorization)
        return Response.json({ __type: "InvalidSignatureException" }, { status: 400 });
      const request = JSON.parse(body) as Record<string, string>;
      asked.push(`${request.KeyId} ${request.MessageType} ${request.SigningAlgorithm}`);
      const signature = await key.sign(fromB64(request.Message ?? ""));
      return Response.json({ KeyId: request.KeyId, Signature: b64(signature) });
    };
    const signer = awsKmsSigner({
      authority: "forgeron-release-test",
      region: "eu-west-3",
      keyId: "alias/forgeron-build",
      credentials,
      fetch: kms,
    });

    const built = await sealedBundle({
      org: "acme",
      app: "local.hello",
      version: "1.0.0",
      migrations: [],
    });
    const envelope = JSON.parse(atob(built.files["signature.json"] ?? "")) as {
      signatures: { role: string; dsseEnvelope: { payload: string } }[];
    };
    const publisher = envelope.signatures.find((s) => s.role === "publisher");
    const statement: unknown = JSON.parse(atob(publisher?.dsseEnvelope.payload ?? ""));

    expect(await sealBuild("sha256:" + "0".repeat(64), statement, signer)).toEqual({
      ok: false,
      reason: "other_bundle",
    });
    expect(await sealBuild(built.digest, { nope: 1 }, signer)).toEqual({
      ok: false,
      reason: "invalid_statement",
    });
    const sealed = await sealBuild(built.digest, statement, signer);
    expect(sealed.ok).toBe(true);
    expect(asked).toEqual(["alias/forgeron-build RAW ED25519_SHA_512"]);

    // signature.json with the build seal from the KMS in place of the test's own.
    const signatures = envelope.signatures.map((s) =>
      s.role === "build" && sealed.ok ? sealed.seal : s,
    );
    const signature = new TextEncoder().encode(JSON.stringify({ ...envelope, signatures }));
    const checked = await verifySeals(
      built.digest,
      signature,
      { appId: "local.hello", version: "1.0.0", permissions: [] },
      [],
      {
        root: trustRoot("acme") as never,
        revoked: new Set(),
        organization: "acme",
        developerMode: false,
      },
      "2026-12-17T12:00:00Z",
    );
    expect(checked).toMatchObject({ ok: true, distribution: "internal" });
    expect(checked.ok && checked.sealedBy).toContain("forgeron-release-test");

    // A refusal of the KMS is an error, never a seal.
    const denied = awsKmsSigner({
      authority: "forgeron-release-test",
      region: "eu-west-3",
      keyId: "alias/forgeron-build",
      credentials: { ...credentials, secretAccessKey: "wrong" },
      fetch: kms,
    });
    await expect(sealBuild(built.digest, statement, denied)).rejects.toThrow(/InvalidSignature/);
  });
});
