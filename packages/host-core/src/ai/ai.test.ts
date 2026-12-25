import { readFileSync } from "node:fs";

import { AiGenerateArgs, type AiEvent } from "@stackforge/contracts/host-api";
import { describe, expect, it } from "vitest";

import { costOf, estimateInput } from "./book.ts";
import { AnswerReader } from "./reader.ts";
import { simulated } from "./simulated.ts";
import { wireRequest } from "./wire.ts";

/** The cases the Rust host reads too (`crates/sf-ai/tests/fixtures.rs`). */
// oxlint-disable-next-line typescript/no-explicit-any
const cases = (name: string): any[] =>
  JSON.parse(
    readFileSync(new URL(`../../../../fixtures/ai/${name}.json`, import.meta.url), "utf8"),
  );

describe("fixtures/ai", () => {
  it.each(cases("wire"))("asks: $name", ({ target, args, input_estimate, request }) => {
    const call = AiGenerateArgs.parse(args);
    expect(wireRequest(target, call)).toEqual(request);
    expect(estimateInput(call)).toBe(input_estimate);
  });

  it.each(cases("read"))("reads, cut anywhere: $name", ({ api, stream, events, answer }) => {
    for (let at = 0; at <= stream.length; at += 1) {
      const heard: AiEvent[] = [];
      const reader = new AnswerReader(api, (event) => heard.push(event));
      reader.push(stream.slice(0, at));
      reader.push(stream.slice(at));
      expect(reader.end()).toEqual(answer);
      expect(heard).toEqual(events);
    }
  });

  it.each(cases("simulated"))("makes up: $name", ({ args, text }) => {
    expect(simulated(AiGenerateArgs.parse(args))).toBe(text);
  });

  it.each(cases("cost"))("costs $cost", ({ price, tokens, cost }) => {
    expect(costOf(price, tokens)).toBe(cost);
  });
});
