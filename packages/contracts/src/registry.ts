import { z } from "zod";

import { BundleSchema } from "./bundle/schema.ts";
import {
  ReleaseStatementSchema,
  ReviewStatementSchema,
  SignatureEnvelopeSchema,
} from "./bundle/signature.ts";
import { AuditEvent } from "./host-api/audit.ts";
import {
  QueueDelivery,
  QueueDeliveryReply,
  ScheduleFire,
  ScheduleFireReply,
} from "./host-api/callbacks.ts";
import { HostCall, HostReply } from "./host-api/envelope.ts";
import { HostOps } from "./host-api/ops.ts";
import { RecordingExchange, RecordingHeader } from "./host-api/recording.ts";
import { ManifestShapeSchema } from "./manifest/schema.ts";
import { ShellMessage, WorkerMessage } from "./worker/messages.ts";
import { WorkerRecordingHeader, WorkerRecordingLine } from "./worker/recording.ts";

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
  "host-api-call": HostCall,
  "host-api-reply": HostReply,
  "host-api-ops": HostOps,
  "host-api-callbacks": z.union([QueueDelivery, ScheduleFire]),
  "host-api-callback-replies": z.union([QueueDeliveryReply, ScheduleFireReply]),
  "host-api-audit-event": AuditEvent,
  "host-api-recording": z.union([RecordingHeader, RecordingExchange]),
  "worker-shell-message": ShellMessage,
  "worker-message": WorkerMessage,
  "worker-recording": z.union([WorkerRecordingHeader, WorkerRecordingLine]),
};
