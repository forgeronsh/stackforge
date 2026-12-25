import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { FIXTURES, folderCases, jsonCases, readJson } from "./testing.ts";

// The committed JSON Schemas, read by a validator that knows nothing of Zod: what the Rust side
// and any other reader will see. Cases in invalid-rules/ pass the shape on purpose.

const ajv = new Ajv2020({ strict: true, validateFormats: false, allErrors: true });

function validator(name: string) {
  const schema = JSON.parse(
    readFileSync(join(FIXTURES, "..", "schemas", `${name}.schema.json`), "utf8"),
  ) as object;
  return ajv.compile(schema);
}

const cases: [string, unknown[], unknown[]][] = [
  [
    "bundle",
    folderCases("bundle/valid").map((n) =>
      readJson(join(FIXTURES, "bundle/valid", n, "bundle.json")),
    ),
    jsonCases("bundle/invalid").map(([, v]) => v),
  ],
  [
    "manifest",
    jsonCases("manifest/valid").map(([, v]) => v),
    jsonCases("manifest/invalid").map(([, v]) => v),
  ],
  [
    "signature",
    jsonCases("signature/valid").map(([, v]) => v),
    jsonCases("signature/invalid").map(([, v]) => v),
  ],
  ["release-statement", jsonCases("release-statement/valid").map(([, v]) => v), []],
  [
    "diagnostics",
    jsonCases("diagnostics/valid").map(([, v]) => v),
    jsonCases("diagnostics/invalid").map(([, v]) => v),
  ],
  ...[
    "trust-root",
    "trust-envelope",
    "identity",
    "countersign",
    "clearance",
    "revocations",
    "stop-order",
    "stop-lift",
    "ticket-claims",
    "runtime-release",
    "integrity-report",
    "integrity-verdict",
    "deploy-request",
    "deploy",
    "deploy-event",
    "deploy-seal",
    "deploy-confirm",
    "rollback-request",
    "install-package",
    "api-error",
    "host-api-audit-checkpoint",
  ].map((name): [string, unknown[], unknown[]] => [
    name,
    jsonCases(`${name}/valid`).map(([, v]) => v),
    jsonCases(`${name}/invalid`).map(([, v]) => v),
  ]),
];

describe.each(cases)("schemas/%s.schema.json", (name, valid, invalid) => {
  const validate = validator(name);

  it("accepts every valid fixture", () => {
    for (const value of valid) {
      validate(value);
      expect(validate.errors ?? []).toEqual([]);
    }
  });

  it("refuses every invalid fixture", () => {
    for (const value of invalid) expect(validate(value)).toBe(false);
  });
});

describe.each(["trust-root", "deploy-request"])("schemas/%s.schema.json", (name) => {
  it("accepts the shape of every invalid-rules case", () => {
    const validate = validator(name);
    for (const [, value] of jsonCases(`${name}/invalid-rules`)) expect(validate(value)).toBe(true);
  });
});

describe("schemas/manifest.schema.json", () => {
  it("accepts the shape of every invalid-rules case", () => {
    const validate = validator("manifest");
    for (const [, value] of jsonCases("manifest/invalid-rules")) expect(validate(value)).toBe(true);
  });
});
