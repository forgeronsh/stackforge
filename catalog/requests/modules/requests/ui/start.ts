// What the next form starts with: a sentence written in the catalog. Read once.
import type { Started } from "../../../shared/flow/sentence.ts";

let next: Started | null = null;

export function startWith(started: Started | null): void {
  next = started;
}
export function takeStart(type: string): Record<string, string> {
  const values = next?.type === type ? next.values : {};
  next = null;
  return values;
}
