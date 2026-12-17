import { checkManifest } from "./rules.ts";
import { ManifestShapeSchema } from "./schema.ts";

/** The shape plus the rules across fields: what the build, the runtime and Forgeron Cloud apply. */
export const ManifestSchema = ManifestShapeSchema.superRefine(checkManifest);
