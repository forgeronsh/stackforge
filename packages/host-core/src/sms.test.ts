import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  maskedNumber,
  smsAccount,
  smsAnswer,
  smsOutcome,
  smsParts,
  smsRequest,
  smsStateRequest,
  type SmsAccount,
} from "./sms.ts";

interface Cases {
  parts: { text: string; gsm: boolean; parts: number }[];
  accounts: { given: unknown; known: boolean }[];
  masks: { number: string; shown: string }[];
  now: number;
  sends: { account: SmsAccount; to: string; text: string; request: unknown }[];
  asks: { account: SmsAccount; ref: string; request: unknown }[];
  answers: { account: SmsAccount; status: number; body: string; answer: unknown }[];
  outcomes: { account: SmsAccount; status: number; body: string; outcome: unknown }[];
}
const file = new URL("../../../fixtures/sms/cases.json", import.meta.url);
const cases = JSON.parse(readFileSync(file, "utf8")) as Cases;

describe("a text message", () => {
  it("is counted as the provider bills it", () => {
    for (const { text, gsm, parts } of cases.parts)
      expect({ text, ...smsParts(text) }).toEqual({ text, gsm, parts });
  });

  it("leaves from an account that can be one", () => {
    for (const { given, known } of cases.accounts)
      expect([given, smsAccount(given)]).toEqual([given, known ? given : null]);
  });

  it("is asked for as each provider wants it", async () => {
    const { now } = cases;
    for (const { account, to, text, request } of cases.sends)
      expect(await smsRequest(account, { to, text }, now)).toEqual(request);
    for (const { account, ref, request } of cases.asks)
      expect(await smsStateRequest(account, ref, now)).toEqual(request);
  });

  it("is followed, and no reason holds the number", () => {
    for (const { account, status, body, answer } of cases.answers)
      expect([body, smsAnswer(account, status, body)]).toEqual([body, answer]);
    for (const { account, status, body, outcome } of cases.outcomes)
      expect([body, smsOutcome(account, status, body)]).toEqual([body, outcome]);
    for (const { number, shown } of cases.masks) expect(maskedNumber(number)).toBe(shown);
  });
});
