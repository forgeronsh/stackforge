import type { z } from "zod";

import { BundleSchema } from "./bundle/schema.ts";
import {
  ReleaseStatementSchema,
  ReviewStatementSchema,
  SignatureEnvelopeSchema,
} from "./bundle/signature.ts";
import { DiagnosticsReport } from "./diagnostics/schema.ts";
import { ManifestShapeSchema } from "./manifest/schema.ts";

/**
 * Every contract with a committed JSON Schema: `schemas/<name>.schema.json` is written from the
 * Zod schema registered here, and the Rust types are generated from that file.
 */
export const CONTRACT_SCHEMAS: Record<string, z.ZodType> = {
  bundle: BundleSchema,
  signature: SignatureEnvelopeSchema,
  "release-statement": ReleaseStatementSchema,
  "review-statement": ReviewStatementSchema,
  manifest: ManifestShapeSchema,
  diagnostics: DiagnosticsReport,
};
