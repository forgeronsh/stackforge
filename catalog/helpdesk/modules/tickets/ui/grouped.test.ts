import { expect, test } from "vitest";

import { grouped } from "./grouped.ts";

const say = (text: string, side?: string) => ({
  text,
  kind: side ? "side" : "in",
  side: side ? { id: side } : null,
});

test("each side chat is one group, where its last message is", () => {
  const [a, depot, b, other, answer] = [
    say("a"),
    say("depot?", "s1"),
    say("b"),
    say("other?", "s2"),
    say("yes", "s1"),
  ] as const;
  expect(grouped([a, depot, b, other, answer])).toEqual([a, b, [other], [depot, answer]]);
});
