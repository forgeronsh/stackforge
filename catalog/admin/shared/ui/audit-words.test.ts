import { expect, it } from "vitest";

import { isChange } from "../audit-reads.ts";
import { actorName, sentence, type Names } from "./audit-words.ts";

const names: Names = {
  app: (id) => (id === "tasks" ? "Tasks" : id),
  team: (id) => (id === "sales" ? "Sales" : id),
  person: (id) => (id === "per_1" ? "Jules Petit" : "Someone who left"),
};

it("says what was done with the names people know", () => {
  expect(sentence({ op: "admin.apps.set_access", resource: "tasks" }, names)).toBe(
    "changed who opens Tasks",
  );
  expect(sentence({ op: "admin.teams.set_member", resource: "sales" }, names)).toBe(
    "changed who is in Sales",
  );
  expect(sentence({ op: "admin.apps.approve", resource: null }, names)).toBe("approved a version");
});

it("says an event of an app, and an operation it does not know, in plain words", () => {
  expect(sentence({ op: "audit.record", resource: "discount.approved" }, names)).toBe(
    "recorded “discount approved”",
  );
  expect(sentence({ op: "new.thing_done", resource: "x" }, names)).toBe(
    "did “new thing done” on x",
  );
});

it("names who did it", () => {
  expect(actorName({ actor: { kind: "user", id: "per_1" } }, names)).toBe("Jules Petit");
  expect(actorName({ actor: { kind: "job", id: "nightly" } }, names)).toBe("The app itself");
});

it("keeps what changed and what was refused, not the reads", () => {
  expect(isChange({ op: "admin.members.list", decision: "allow" })).toBe(false);
  expect(isChange({ op: "admin.members.list", decision: "deny" })).toBe(true);
  expect(isChange({ op: "admin.members.invite", decision: "allow" })).toBe(true);
});
