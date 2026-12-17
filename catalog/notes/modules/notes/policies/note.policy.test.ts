import type { Person } from "@stackforge/sdk";
import { testPerson } from "@stackforge/sdk/testing";
import { expect, test } from "vitest";

import type { NoteRow } from "../domain/entities/note.entity.ts";
import { notePolicy } from "./note.policy.ts";

const person = (id: string, levels: string[] = ["read", "write"]): { person: Person } => ({
  person: testPerson(id, { levels }),
});
const note = (visibility: "team" | "private"): NoteRow => ({
  id: "nt_1",
  authorId: "p_ada",
  title: "Plan",
  body: "",
  tags: [],
  visibility,
  pinned: false,
  trashedAt: null,
});
const { read, change } = notePolicy.rules as Record<
  string,
  (who: { person: Person }, n: NoteRow) => boolean
>;

test("a team note is read by all, a private one by its author only", () => {
  expect(read!(person("p_bob"), note("team"))).toBe(true);
  expect(read!(person("p_bob"), note("private"))).toBe(false);
  expect(read!(person("p_ada"), note("private"))).toBe(true);
});

test("the author changes a note, a manager changes team notes only", () => {
  expect(change!(person("p_ada"), note("private"))).toBe(true);
  expect(change!(person("p_bob"), note("team"))).toBe(false);
  expect(change!(person("p_bob", ["read", "write", "admin"]), note("team"))).toBe(true);
  expect(change!(person("p_bob", ["read", "write", "admin"]), note("private"))).toBe(false);
});
