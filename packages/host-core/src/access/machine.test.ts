import { expect, test } from "vitest";

import { bearerKey, isMachineKey, keyHint, machineKey } from "../index.ts";

test("a key is its random bytes and their checksum, the same as in Rust", () => {
  const zero = machineKey(new Uint8Array(32));
  expect(zero).toBe(`sfk_${"0".repeat(43)}2CZclj`);
  expect(machineKey(new Uint8Array(32).fill(255)).slice(-6)).toBe("3sRzl1");
  expect(keyHint(zero)).toBe("sfk_0000…");
});

test("a mistyped key is told from a real one", () => {
  const key = machineKey(crypto.getRandomValues(new Uint8Array(32)));
  expect(isMachineKey(key)).toBe(true);
  const other = key[20] === "a" ? "b" : "a";
  expect(isMachineKey(`${key.slice(0, 20)}${other}${key.slice(21)}`)).toBe(false);
  expect(isMachineKey(key.slice(0, -1))).toBe(false);
});

test("only a key of ours is read from the header", () => {
  expect(bearerKey("Bearer sfk_x")).toBe("sfk_x");
  expect(bearerKey("bearer  sfk_x")).toBe("sfk_x");
  for (const other of [null, "", "sfk_x", "Basic sfk_x", "Bearer eyJ.a.b"])
    expect(bearerKey(other)).toBeNull();
});
