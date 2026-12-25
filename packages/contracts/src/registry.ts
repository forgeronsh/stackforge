import { z } from "zod";

import { BundleSchema } from "./bundle/schema.ts";
import {
  ReleaseStatementSchema,
  ReviewStatementSchema,
  SignatureEnvelopeSchema,
} from "./bundle/signature.ts";
import {
  ApiErrorSchema,
  DeployConfirmSchema,
  DeployEventSchema,
  DeployRequestSchema,
  DeploySchema,
  DeploySealSchema,
  InstallPackageSchema,
  RollbackRequestSchema,
} from "./deploy/schema.ts";
import { DiagnosticsReport } from "./diagnostics/schema.ts";
import { AuditCheckpoint, AuditEvent } from "./host-api/audit.ts";
import {
  PersonAsk,
  PersonAskReply,
  QueueDelivery,
  QueueDeliveryReply,
  RunAdvance,
  RunAdvanceReply,
  RunReplay,
  RunReplayReply,
  ScheduleFire,
  ScheduleFireReply,
} from "./host-api/callbacks.ts";
import { HostCall, HostReply } from "./host-api/envelope.ts";
import { HostOps } from "./host-api/ops.ts";
import { RecordingExchange, RecordingHeader } from "./host-api/recording.ts";
import { ManifestShapeSchema } from "./manifest/schema.ts";
import {
  ClearanceSchema,
  PartnerApprovalSchema,
  CountersignSchema,
  IdentitySchema,
  IntegrityReportSchema,
  IntegrityVerdictSchema,
  RevocationsSchema,
  StopLiftSchema,
  StopOrderSchema,
  RuntimeReleaseSchema,
  TicketClaimsSchema,
  TrustEnvelopeSchema,
  TrustRootSchema,
} from "./trust/schema.ts";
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
  "host-api-call": HostCall.meta({ id: "HostCall" }),
  "host-api-reply": HostReply.meta({ id: "HostReply" }),
  "host-api-ops": HostOps.meta({ id: "HostOps" }),
  "host-api-callbacks": z
    .union([QueueDelivery, ScheduleFire, RunAdvance, RunReplay, PersonAsk])
    .meta({ id: "HostCallback" }),
  "host-api-callback-replies": z
    .union([QueueDeliveryReply, ScheduleFireReply, RunAdvanceReply, RunReplayReply, PersonAskReply])
    .meta({ id: "HostCallbackReply" }),
  "host-api-audit-event": AuditEvent.meta({ id: "AuditEvent" }),
  "host-api-audit-checkpoint": AuditCheckpoint.meta({ id: "AuditCheckpoint" }),
  "host-api-recording": z
    .union([RecordingHeader, RecordingExchange])
    .meta({ id: "HostRecordingLine" }),
  "worker-shell-message": ShellMessage.meta({ id: "ShellMessage" }),
  "worker-message": WorkerMessage.meta({ id: "WorkerMessage" }),
  "worker-recording": z
    .union([WorkerRecordingHeader, WorkerRecordingLine])
    .meta({ id: "WorkerRecordingLine" }),
  diagnostics: DiagnosticsReport,
  "trust-root": TrustRootSchema,
  "trust-envelope": TrustEnvelopeSchema,
  identity: IdentitySchema,
  countersign: CountersignSchema,
  clearance: ClearanceSchema,
  "partner-approval": PartnerApprovalSchema,
  revocations: RevocationsSchema,
  "stop-order": StopOrderSchema,
  "stop-lift": StopLiftSchema,
  "ticket-claims": TicketClaimsSchema,
  "runtime-release": RuntimeReleaseSchema,
  "integrity-report": IntegrityReportSchema,
  "integrity-verdict": IntegrityVerdictSchema,
  "deploy-request": DeployRequestSchema,
  deploy: DeploySchema,
  "deploy-event": DeployEventSchema,
  "deploy-seal": DeploySealSchema,
  "deploy-confirm": DeployConfirmSchema,
  "rollback-request": RollbackRequestSchema,
  "install-package": InstallPackageSchema,
  "api-error": ApiErrorSchema,
};
