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
    title: "No Stackforge project (app.ts and package.json) in this folder or above it",
    severity: "error",
    fixes: [],
  },
  SF0002: { title: "Unknown command, option or argument", severity: "error", fixes: [] },
  SF0003: { title: "The folder for the new project is not empty", severity: "error", fixes: [] },
  SF0004: { title: "The name cannot name an app", severity: "error", fixes: [] },
  SF0005: {
    title: "A question needs an answer and there is no terminal to ask it",
    severity: "error",
    fixes: [],
  },
  SF0006: { title: "Unknown template", severity: "error", fixes: [] },
  SF0007: { title: "Bun is not found", severity: "error", fixes: [] },
  SF0008: { title: "The project's dependencies are not installed", severity: "error", fixes: [] },
  SF0009: { title: "Installing the dependencies failed", severity: "error", fixes: [] },
  SF0010: {
    title: "The Stackforge packages to install are not found",
    severity: "error",
    fixes: [],
  },
  SF0011: { title: "A file cannot be read or written", severity: "error", fixes: [] },
  SF0012: { title: "The Local Runtime could not start", severity: "error", fixes: [] },
  SF0013: {
    title: "This computer is not signed in to Forgeron Cloud",
    severity: "error",
    fixes: [],
  },
  SF0014: { title: "Forgeron Cloud cannot be reached", severity: "error", fixes: [] },
  SF0015: {
    title: "Forgeron Cloud refused to sign this computer in or to renew its Identity",
    severity: "error",
    fixes: [],
  },
  SF0016: { title: "No Forgeron Cloud address is set", severity: "error", fixes: [] },
  SF0017: { title: "This system cannot confine the build", severity: "error", fixes: [] },
  SF0018: { title: "The project has no lockfile to deploy", severity: "error", fixes: [] },
  SF0019: { title: "No Organization to deploy to", severity: "error", fixes: [] },
  SF0020: {
    title: "The running `stackforge dev` cannot be asked, or refused",
    severity: "error",
    fixes: [],
  },
  SF0021: { title: "The test mail of an app did not leave", severity: "error", fixes: [] },
  SF0022: { title: "A chat channel did not take the test message", severity: "error", fixes: [] },
  SF0023: { title: "The test text message did not leave", severity: "error", fixes: [] },
  SF1001: {
    title: "An action that writes has no test",
    severity: "error",
    fixes: ["add-test"],
  },
  SF1002: { title: "A value object, entity or policy has no test", severity: "error", fixes: [] },
  SF1003: {
    title: "An action is defined outside the actions/ folder of its module",
    severity: "error",
    fixes: ["move"],
  },
  SF1004: {
    title: "A domain file imports something outside the domain",
    severity: "error",
    fixes: [],
  },
  SF1005: {
    title: "A module reaches another module other than through its index.ts and uses",
    severity: "error",
    fixes: [],
  },
  SF1006: {
    title: "A module reads or writes a table of another module",
    severity: "error",
    fixes: [],
  },
  SF1007: { title: "A ui/ file imports from data/", severity: "error", fixes: [] },
  SF1008: { title: "A node: or bun: import in modules/ or shared/", severity: "error", fixes: [] },
  SF1009: { title: "A file of the app is longer than 300 lines", severity: "warning", fixes: [] },
  SF1010: {
    title: "An action, a query or a route has no description",
    severity: "error",
    fixes: [],
  },
  SF1011: {
    title: "A declaration is not at the top level of its file",
    severity: "error",
    fixes: [],
  },
  SF1012: { title: "A declaration is not a named export const", severity: "error", fixes: [] },
  SF1013: {
    title: "A field read without running the app is not a literal",
    severity: "error",
    fixes: [],
  },
  SF1014: {
    title: "An SDK call is wrapped in a function of the app",
    severity: "error",
    fixes: [],
  },
  SF1015: {
    title: "An action name does not start with its module, or is used twice",
    severity: "error",
    fixes: [],
  },
  SF1016: { title: "authorize() names a policy that does not exist", severity: "error", fixes: [] },
  SF1017: { title: "An emitted event is not declared in emits", severity: "error", fixes: [] },
  SF1019: { title: "A dynamic import in modules/", severity: "error", fixes: [] },
  SF1020: {
    title: "A capability is used without its permission in app.ts",
    severity: "error",
    fixes: ["add-permission"],
  },
  SF1022: { title: "No app.ts at the root of the project", severity: "error", fixes: [] },
  SF1023: {
    title: "The modules of app.ts and the modules/ folder differ",
    severity: "error",
    fixes: [],
  },
  SF1024: { title: "A file of the app does not parse", severity: "error", fixes: [] },
  SF1025: { title: "A declaration lacks a required field", severity: "error", fixes: [] },
  SF1026: {
    title: "A permission of app.ts does not match the catalog",
    severity: "error",
    fixes: [],
  },
  SF1027: {
    title: "An access level is neither built in nor declared in app.ts",
    severity: "error",
    fixes: [],
  },
  SF1028: {
    title: "Two declarations of the same kind have the same name",
    severity: "error",
    fixes: [],
  },
  SF1029: {
    title: "A migration does not apply on the schema the earlier ones built",
    severity: "error",
    fixes: [],
  },
  SF1030: {
    title: "A migration drops a table or a column the previous version has",
    severity: "error",
    fixes: [],
  },
  SF1031: {
    title: "A migration renames or removes what the previous version reads",
    severity: "error",
    fixes: [],
  },
  SF1032: {
    title: "A migration deletes or overwrites rows the previous version wrote",
    severity: "error",
    fixes: [],
  },
  SF1033: {
    title: "A migration adds a NOT NULL column without a default to an existing table",
    severity: "error",
    fixes: [],
  },
  SF1034: {
    title: "A migration adds a unique index to an existing table",
    severity: "error",
    fixes: [],
  },
  SF1035: {
    title: "A migration runs a statement the host runs itself",
    severity: "error",
    fixes: [],
  },
  SF1036: {
    title: "A migration drops an index or a trigger the previous version has",
    severity: "warning",
    fixes: [],
  },
  SF1037: {
    title: "A migration adds a trigger to an existing table",
    severity: "warning",
    fixes: [],
  },
  SF1038: {
    title: "A migration is declared destructive: the update waits for a confirmation",
    severity: "warning",
    fixes: [],
  },
  SF1039: {
    title: "The app declares something Stackforge does not support yet",
    severity: "error",
    fixes: [],
  },
  SF1040: { title: "A rate limit cannot be applied as written", severity: "error", fixes: [] },
  SF1041: {
    title: "A migration checks a foreign key only when the transaction ends",
    severity: "error",
    fixes: [],
  },
  SF1042: { title: "A compute cannot run as written", severity: "error", fixes: [] },
  SF2001: { title: "The manifest does not match its JSON Schema", severity: "error", fixes: [] },
  SF2002: {
    title: "The manifest breaks a rule across its fields",
    severity: "error",
    fixes: [],
  },
  SF2003: {
    title: "The written bundle does not match its bundle.json",
    severity: "error",
    fixes: [],
  },
  SF2004: {
    title: "An action or a query of the previous version is gone",
    severity: "warning",
    fixes: [],
  },
  SF2005: {
    title: "An action no longer takes what the previous version took",
    severity: "warning",
    fixes: [],
  },
  SF2006: {
    title: "An action or an event gives less than the previous version gave",
    severity: "warning",
    fixes: [],
  },
  SF2007: {
    title: "An event of the previous version is no longer emitted",
    severity: "warning",
    fixes: [],
  },
  SF2008: {
    title: "A Bridge operation is gone or changed without a new major version",
    severity: "warning",
    fixes: [],
  },
  SF3001: { title: "A definition file failed to load", severity: "error", fixes: [] },
  SF3002: {
    title: "A definition read in the code was not found when the app ran",
    severity: "error",
    fixes: [],
  },
  SF3003: {
    title: "A definition found when the app ran is not readable in the code",
    severity: "error",
    fixes: [],
  },
  SF3004: {
    title: "A schema reference of the manifest points to no schema",
    severity: "error",
    fixes: [],
  },
  SF3005: { title: "Bundling the app failed", severity: "error", fixes: [] },
  SF3006: { title: "A schema cannot be written as JSON Schema", severity: "error", fixes: [] },
  SF3007: {
    title: "An emitted event has no declared payload schema",
    severity: "warning",
    fixes: [],
  },
  SF3008: {
    title: "The project has no @stackforge/sdk/worker to serve requests",
    severity: "warning",
    fixes: [],
  },
  SF3009: {
    title: "A file of public/ cannot go in the bundle",
    severity: "error",
    fixes: [],
  },
  SF4001: { title: "The host refused a malformed call", severity: "error", fixes: [] },
  SF4002: { title: "The host does not know this operation", severity: "error", fixes: [] },
  SF4003: { title: "The call has no valid app token", severity: "error", fixes: [] },
  SF4004: {
    title: "The app uses a resource its manifest does not declare",
    severity: "error",
    fixes: [],
  },
  SF4005: {
    title: "The app lacks the permission this operation needs",
    severity: "error",
    fixes: [],
  },
  SF4006: { title: "No agreement covers this data domain", severity: "error", fixes: [] },
  SF4007: {
    title: "The person ticket is missing, expired or for another app",
    severity: "error",
    fixes: [],
  },
  SF4008: { title: "The value is larger than the host allows", severity: "error", fixes: [] },
  SF4009: { title: "This SQL statement is not allowed in an app", severity: "error", fixes: [] },
  SF4010: { title: "The write breaks a database constraint", severity: "error", fixes: [] },
  SF4011: { title: "The SQL statement failed", severity: "error", fixes: [] },
  SF4012: { title: "The value changed since it was read", severity: "error", fixes: [] },
  SF4013: { title: "The app sends too many calls", severity: "error", fixes: [] },
  SF4014: { title: "The operation took too long", severity: "error", fixes: [] },
  SF4015: { title: "The host cannot serve this operation right now", severity: "error", fixes: [] },
  SF4016: {
    title: "The runtime is modified: sensitive access is paused",
    severity: "error",
    fixes: [],
  },
  SF4018: {
    title: "The call needs a person of the organization",
    severity: "error",
    fixes: [],
  },
  SF4019: { title: "The AI budget of the month is used up", severity: "error", fixes: [] },
  SF4020: {
    title: "The organization does not let the app use this model",
    severity: "error",
    fixes: [],
  },
  SF4021: { title: "The organization has not set up AI", severity: "error", fixes: [] },
  SF4022: { title: "The connector is not connected yet", severity: "error", fixes: [] },
  SF4099: { title: "The host failed: this is a bug", severity: "error", fixes: [] },
  SF5001: { title: "The build worker received an unknown message", severity: "error", fixes: [] },
  SF5002: {
    title: "A request came before the worker was ready for it",
    severity: "error",
    fixes: [],
  },
  SF5003: { title: "A line is not valid JSON", severity: "error", fixes: [] },
  SF5004: { title: "A message does not match the worker protocol", severity: "error", fixes: [] },
  SF5005: {
    title: "The CLI and the worker speak different protocol versions",
    severity: "error",
    fixes: [],
  },
  SF5006: { title: "The request was cancelled", severity: "error", fixes: [] },
  SF5007: { title: "The worker is busy with another request", severity: "error", fixes: [] },
  SF5008: { title: "A request reuses the id of a request in flight", severity: "error", fixes: [] },
  SF5009: { title: "The worker failed to carry out the request", severity: "error", fixes: [] },
  SF5010: { title: "The build worker stopped or could not start", severity: "error", fixes: [] },
  SF6001: {
    title: "The bundle asks for a permission its manifest does not declare",
    severity: "error",
    fixes: ["declare-permission"],
  },
  SF6002: { title: "The bundle has no seal this server trusts", severity: "error", fixes: [] },
  SF6003: { title: "A seal does not match the bundle", severity: "error", fixes: [] },
  SF6004: { title: "The certificate behind a seal is not trusted", severity: "error", fixes: [] },
  SF6005: { title: "Something this version relies on was revoked", severity: "error", fixes: [] },
  SF6006: {
    title: "The app uses exceptional access without a valid Clearance",
    severity: "error",
    fixes: ["submit-clearance"],
  },
  SF6007: {
    title: "The Clearance belongs to another organization",
    severity: "error",
    fixes: [],
  },
  SF6008: {
    title: "No Countersign lets this developer act for the organization",
    severity: "error",
    fixes: ["join-organization"],
  },
  SF6009: { title: "The development version has expired", severity: "error", fixes: ["redeploy"] },
  SF6010: {
    title: "The revocation list is too old to be trusted",
    severity: "warning",
    fixes: [],
  },
  SF6011: {
    title: "The trust root is older than the one already known",
    severity: "error",
    fixes: [],
  },
  SF6012: { title: "The runtime is not an official release", severity: "warning", fixes: [] },
  SF6013: { title: "The runtime failed its self-check", severity: "warning", fixes: [] },
  SF6014: { title: "The audit log chain is broken", severity: "error", fixes: [] },
  SF6015: { title: "The host ticket is expired or for another app", severity: "error", fixes: [] },
  SF6016: { title: "Your Identity has expired: log in again", severity: "error", fixes: ["login"] },
  SF6017: {
    title: "The Partner approval of this app is not valid",
    severity: "warning",
    fixes: [],
  },
  SF6018: {
    title: "The app asks for more than its Partner approval allows",
    severity: "warning",
    fixes: [],
  },
  SF6019: {
    title: "The forgeron. identifiers belong to Official apps",
    severity: "error",
    fixes: [],
  },
  SF6020: {
    title: "This organization accepts only Official and Partner apps",
    severity: "error",
    fixes: [],
  },
  SF6021: {
    title: "Join the Developer Program before you submit an app",
    severity: "error",
    fixes: [],
  },
  SF6022: {
    title: "This app identifier is not yours to submit",
    severity: "error",
    fixes: [],
  },
  SF6023: {
    title: "A version of this app already waits for its review",
    severity: "error",
    fixes: [],
  },
  SF6024: {
    title: "This version of the app was already submitted",
    severity: "error",
    fixes: [],
  },
  SF6025: {
    title: "This version is already in the Marketplace",
    severity: "error",
    fixes: [],
  },
  SF6026: { title: "This app is not on your profile", severity: "error", fixes: [] },
  SF6027: {
    title: "Make the app public before you ask for the Marketplace",
    severity: "error",
    fixes: [],
  },
  SF6028: { title: "The Marketplace is asked with a submission", severity: "error", fixes: [] },
  SF6029: { title: "A public app says what it does", severity: "error", fixes: [] },
  SF6030: { title: "You are a Partner already", severity: "error", fixes: [] },
  SF6031: { title: "You cannot ask to be a Partner yet", severity: "error", fixes: [] },
  SF6032: { title: "This permission needs a Clearance", severity: "error", fixes: [] },
  SF6033: {
    title: "This organization accepts only apps built by Forgeron Cloud",
    severity: "error",
    fixes: ["redeploy"],
  },
  SF6034: { title: "Too many service keys are active", severity: "error", fixes: [] },
  SF6035: {
    title: "A service key only uploads a bundle and has it sealed",
    severity: "error",
    fixes: [],
  },
  SF6036: {
    title: "The developer has not sealed this version",
    severity: "error",
    fixes: ["redeploy"],
  },
  SF6037: {
    title: "This version needs a build made by Forgeron Cloud",
    severity: "error",
    fixes: ["redeploy"],
  },
  SF6038: {
    title: "This instance is in isolation mode",
    severity: "error",
    fixes: ["redeploy"],
  },
  SF7012: {
    title: "The rebuild from your source is not the bundle you built",
    severity: "error",
    fixes: [],
  },
  SF7013: { title: "The bundle is not whole", severity: "error", fixes: [] },
  SF7014: { title: "The analysis of the bundle does not allow it", severity: "error", fixes: [] },
  SF7001: { title: "The deploy request is malformed", severity: "error", fixes: [] },
  SF7002: {
    title: "You cannot deploy this app to this organization",
    severity: "error",
    fixes: [],
  },
  SF7003: {
    title: "A file listed for the deploy was never uploaded",
    severity: "error",
    fixes: [],
  },
  SF7004: { title: "The build failed", severity: "error", fixes: [] },
  SF7005: {
    title: "The seal was not given in time: the deploy was cancelled",
    severity: "error",
    fixes: ["redeploy"],
  },
  SF7006: {
    title: "A destructive migration needs your confirmation",
    severity: "error",
    fixes: ["confirm-migrations"],
  },
  SF7007: {
    title: "The version asks for more access: an admin must approve it",
    severity: "info",
    fixes: [],
  },
  SF7008: {
    title: "Rolling back needs restoring the data from before a migration",
    severity: "error",
    fixes: ["rollback-restore"],
  },
  SF7009: { title: "The server refused the install", severity: "error", fixes: [] },
  SF7010: { title: "A newer deploy replaced this one", severity: "info", fixes: [] },
  SF7011: { title: "The source is larger than a deploy allows", severity: "error", fixes: [] },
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
