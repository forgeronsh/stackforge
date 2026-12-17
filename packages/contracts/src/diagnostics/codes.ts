/**
 * The Stackforge codes: `SF` then four digits, the first digit naming the family. A code is
 * never reused: a retired code stays here with `retired: true`, so that its doc page and old
 * logs keep their meaning. Every code has a page at `docs_url(code)`.
 *
 * The four digits leave room: TypeScript (TS2322) and rustc (E0308) use as many. The family in
 * the first digit tells, at a glance, which part of Stackforge to look at.
 */
import { CODE_PATTERN, type Severity } from "./schema.ts";

export const FAMILIES = {
  "0": { name: "cli", title: "Command line and project configuration" },
  "1": { name: "analysis", title: "App analysis and framework rules" },
  "2": { name: "bundle", title: "Bundle and manifest (C1, C2)" },
  "3": { name: "build", title: "Build worker and bundling" },
  "4": { name: "host", title: "Host API (C4)" },
  "5": { name: "worker", title: "Worker protocol (C5)" },
  "6": { name: "trust", title: "Trust: signing, permissions, entitlements" },
  "7": { name: "deploy", title: "Deployment (C7)" },
  "8": { name: "bridges", title: "Bridges between apps" },
  "9": { name: "internal", title: "Internal error: a bug in Stackforge" },
} as const;

export type Family = (typeof FAMILIES)[keyof typeof FAMILIES]["name"];

export interface CodeEntry {
  /** One line, English, no final period: the heading of the doc page. */
  readonly title: string;
  /** The severity the code has unless a project's configuration changes it. */
  readonly severity: Severity;
  /** The names of the fixes this code may carry, in the order they are offered. */
  readonly fixes: readonly string[];
  readonly retired?: true;
}

/**
 * The registry. Phase 0 seeds one code per family that already has a producer in sight; each
 * mission adds the codes it emits, in the same pull request as the producer.
 */
export const CODES = {
  SF0001: {
    title: "No stackforge.config.ts in this folder or above it",
    severity: "error",
    fixes: [],
  },
  SF1001: {
    title: "An action that writes has no test",
    severity: "error",
    fixes: ["add-test"],
  },
  SF1003: {
    title: "An action is defined outside the actions/ folder of its module",
    severity: "error",
    fixes: ["move"],
  },
  SF2001: { title: "The manifest does not match its JSON Schema", severity: "error", fixes: [] },
  SF3001: { title: "A definition file failed to load", severity: "error", fixes: [] },
  SF6001: {
    title: "The bundle asks for a permission its manifest does not declare",
    severity: "error",
    fixes: ["declare-permission"],
  },
  SF9001: { title: "Stackforge failed: this is a bug", severity: "error", fixes: [] },
} as const satisfies Record<string, CodeEntry>;

export type Code = keyof typeof CODES;

export const DOCS_BASE = "https://stackforge.dev/docs/errors/";

/** The doc page of a code. */
export function docsUrl(code: Code): string {
  return `${DOCS_BASE}${code.toLowerCase()}`;
}

/** The family of a well-formed code. */
export function familyOf(code: string): Family | undefined {
  if (!CODE_PATTERN.test(code)) return undefined;
  const digit = code.charAt(2) as keyof typeof FAMILIES;
  return FAMILIES[digit].name;
}

export function isCode(code: string): code is Code {
  return Object.hasOwn(CODES, code);
}
