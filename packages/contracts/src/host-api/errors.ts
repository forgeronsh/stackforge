import { z } from "zod";

/**
 * Every refusal of the host, with its diagnostic code (family SF4, C6). `retryable` tells the
 * caller whether the same call can succeed later without any change.
 */
export const hostErrors = {
  malformed_call: { code: "SF4001", status: 400, retryable: false },
  unknown_op: { code: "SF4002", status: 404, retryable: false },
  unauthenticated: { code: "SF4003", status: 401, retryable: false },
  resource_not_declared: { code: "SF4004", status: 403, retryable: false },
  permission_denied: { code: "SF4005", status: 403, retryable: false },
  data_agreement_missing: { code: "SF4006", status: 403, retryable: false },
  ticket_invalid: { code: "SF4007", status: 401, retryable: false },
  too_large: { code: "SF4008", status: 413, retryable: false },
  forbidden_statement: { code: "SF4009", status: 403, retryable: false },
  constraint_failed: { code: "SF4010", status: 409, retryable: false },
  sql_error: { code: "SF4011", status: 400, retryable: false },
  precondition_failed: { code: "SF4012", status: 412, retryable: false },
  rate_limited: { code: "SF4013", status: 429, retryable: true },
  timeout: { code: "SF4014", status: 504, retryable: true },
  unavailable: { code: "SF4015", status: 503, retryable: true },
  integrity_degraded: { code: "SF4016", status: 503, retryable: false },
  /** C10: the ticket names no person of the directory (a job, a public request, a removed member). */
  person_unknown: { code: "SF4018", status: 404, retryable: false },
  /** The month's AI budget cannot pay for the call. `retry_after`: until the next month. */
  budget_exhausted: { code: "SF4019", status: 429, retryable: false },
  /** The Organization has no such model, or its rules keep the app from it. */
  model_refused: { code: "SF4020", status: 403, retryable: false },
  ai_not_configured: { code: "SF4021", status: 503, retryable: false },
  /** The connector is declared, and nobody said yet where it leads or with which account. */
  not_connected: { code: "SF4022", status: 409, retryable: false },
  internal: { code: "SF4099", status: 500, retryable: true },
} as const;

export type HostErrorKind = keyof typeof hostErrors;

const kinds = Object.keys(hostErrors) as [HostErrorKind, ...HostErrorKind[]];
export const HostErrorKind = z.enum(kinds);

export const HostError = z.strictObject({
  kind: HostErrorKind,
  code: z.string().regex(/^SF4\d{3}$/),
  /** English, one sentence, never a secret value or a row. */
  message: z.string(),
  retryable: z.boolean(),
  /** For a refusal of the Trust model: what was missing, so the CLI can name the fix. */
  permission: z.string().optional(),
  data_domain: z.string().optional(),
  /** Seconds to wait, for `rate_limited`, `unavailable` and `budget_exhausted`. */
  retry_after: z.number().nonnegative().optional(),
});
export type HostError = z.infer<typeof HostError>;

/** Builds a HostError with the code and `retryable` the table gives for its kind. */
export function hostError(
  kind: HostErrorKind,
  message: string,
  extra: Pick<HostError, "permission" | "data_domain" | "retry_after"> = {},
): HostError {
  const entry = hostErrors[kind];
  return { kind, code: entry.code, message, retryable: entry.retryable, ...extra };
}
