import { GUEST_CODE, Guests } from "@stackforge/host-core";
import { beforeEach, expect, it } from "vitest";

import { memorySqlite } from "./sqlite.ts";

let now = 1_800_000_000;
let guests: Guests;
beforeEach(() => {
  now = 1_800_000_000;
  guests = new Guests(memorySqlite(), () => now);
});
const code = (email: string, open = false) =>
  guests.requestCode(email, open, "v_1")?.code ?? "none";

it("signs in who was invited, once, with the code of their address", () => {
  const ada = guests.invite(" Ada@Example.com ");
  expect(ada).toMatchObject({ email: "ada@example.com" });
  expect(ada?.id).toMatch(/^gst_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  expect(guests.invite("ada@example.com")).toEqual(ada);
  const sent = code("ada@example.com");
  expect(sent).toMatch(/^\d{6}$/);
  const session = guests.signIn("ADA@example.com", ` ${sent} `, false);
  expect(guests.whoIs(session?.token ?? "")).toEqual(ada);
  expect(guests.signIn("ada@example.com", sent, false)).toBeNull();
  guests.signOut(session?.token ?? "");
  expect(guests.whoIs(session?.token ?? "")).toBeNull();
});

it("sends nothing to a stranger, unless anyone may come", () => {
  expect(guests.requestCode("eve@example.com", false, "v_1")).toBeNull();
  expect(guests.requestCode("not an address", true, "v_1")).toBeNull();
  const sent = code("eve@example.com", true);
  // The app closed its doors since.
  expect(guests.signIn("eve@example.com", sent, false)).toBeNull();
  expect(guests.signIn("eve@example.com", code("eve@example.com", true), true)).not.toBeNull();
});

it("burns a code after five wrong tries or ten minutes, and sends five an hour", () => {
  guests.invite("ada@example.com");
  let sent = code("ada@example.com");
  for (let i = 0; i < GUEST_CODE.attempts; i++)
    expect(guests.signIn("ada@example.com", "wrong", false)).toBeNull();
  expect(guests.signIn("ada@example.com", sent, false)).toBeNull();
  sent = code("ada@example.com");
  now += GUEST_CODE.seconds;
  expect(guests.signIn("ada@example.com", sent, false)).toBeNull();
  for (let i = 0; i < 3; i++) expect(code("ada@example.com")).toMatch(/^\d{6}$/);
  expect(code("ada@example.com")).toBe("none");
  now += 3600;
  expect(code("ada@example.com")).toMatch(/^\d{6}$/);
});

it("sends one visitor twenty codes an hour, whatever the addresses", () => {
  const ask = (i: number, visitor: string) =>
    guests.requestCode(`guest${i}@example.com`, true, visitor);
  for (let i = 0; i < GUEST_CODE.perVisitor; i++) expect(ask(i, "v_1")).not.toBeNull();
  expect(ask(20, "v_1")).toBeNull();
  expect(ask(20, "v_2")).not.toBeNull();
});

it("knows a guest who was removed no more, nor their sessions", () => {
  const ada = guests.invite("ada@example.com");
  const session = guests.signIn("ada@example.com", code("ada@example.com"), false);
  expect(guests.remove(ada?.id ?? "")).toBe(true);
  expect(guests.whoIs(session?.token ?? "")).toBeNull();
  expect(guests.get(ada?.id ?? "")).toBeNull();
  expect(guests.remove(ada?.id ?? "")).toBe(false);
  expect(code("ada@example.com")).toBe("none");
});
