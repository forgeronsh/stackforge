import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { fromBase64 } from "./bytes.ts";
import { Enclave } from "./enclave.ts";

const at = new URL("../../../fixtures/enclave/sealed.json", import.meta.url);
const { keyBytes, nonce, name, value, sealed } = JSON.parse(readFileSync(at, "utf8")) as {
  keyBytes: number[];
  nonce: string;
  name: string[];
  value: string;
  sealed: string;
};
const bytes = (text: string) => new Uint8Array(fromBase64(text));

it("closes and opens Enclave fields as sf-host does", async () => {
  const enclave = await Enclave.with(new Uint8Array(keyBytes));
  expect(await enclave.seal(name, value, bytes(nonce))).toBe(sealed);
  expect(await enclave.open(name, sealed)).toBe(value);
  expect(await enclave.seal(name, value)).not.toBe(sealed);
  await expect(enclave.open(["acme.people", "employees", "phone"], sealed)).rejects.toThrow(
    "does not open",
  );
  const other = await Enclave.with(new Uint8Array(32));
  await expect(other.open(name, sealed)).rejects.toThrow("does not open");
});
