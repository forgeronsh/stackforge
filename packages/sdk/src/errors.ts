/**
 * One error type for every surface. The code decides what each interface shows: the HTTP
 * status of the API, the `isError` text of MCP, the exit code of the CLI. A domain rule throws
 * `domainError("CONFLICT", "...")`; a refusal of the host comes back with the same codes.
 */
export const ERROR_CODES = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  /** A connector nobody connected yet: say so, and where to do it. */
  NOT_CONNECTED: 409,
  PRECONDITION_FAILED: 412,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ErrorDetails {
  /** The Trust permission that was missing, for a refusal (`email.send`). */
  permission?: string;
  /** The diagnostic code behind it, when there is one (`SF4005`). */
  diagnostic?: string;
  /** Where an input failed validation. */
  issues?: { path: (string | number)[]; message: string }[];
  /** Seconds before the same call can succeed, for `RATE_LIMITED` (the `Retry-After` of the API). */
  retryAfter?: number;
  /** Anything else worth showing; never a secret. */
  data?: Record<string, unknown>;
}

export class StackforgeError extends Error {
  override readonly name = "StackforgeError";
  readonly code: ErrorCode;
  readonly details: ErrorDetails;

  constructor(code: ErrorCode, message: string, details: ErrorDetails = {}, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return ERROR_CODES[this.code];
  }

  /** What the API and the CLI show: code, message and details, nothing internal. */
  toJSON() {
    return { code: this.code, message: this.message, ...this.details };
  }
}

/** The error a domain rule throws: `throw domainError("CONFLICT", "A closed deal cannot move.")`. */
export function domainError(
  code: ErrorCode,
  message: string,
  data?: Record<string, unknown>,
): StackforgeError {
  return new StackforgeError(code, message, data === undefined ? {} : { data });
}

export function isStackforgeError(error: unknown): error is StackforgeError {
  return (
    error instanceof StackforgeError ||
    (error instanceof Error && error.name === "StackforgeError" && "code" in error)
  );
}
