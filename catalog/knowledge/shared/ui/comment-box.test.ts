import { expect, test } from "vitest";

import { withPeople } from "./comment-box.tsx";

test("the names typed keep who they are, the longest first", () => {
  const people = new Map([
    ["Ada", "p_1"],
    ["Ada Martin", "p_2"],
  ]);
  expect(withPeople("Ask @Ada Martin, or @Ada.", people)).toBe(
    "Ask [Ada Martin](person:p_2), or [Ada](person:p_1).",
  );
});
