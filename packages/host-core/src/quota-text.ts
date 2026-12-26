/** How a quota is said to the app that reaches it, and to its admins. */
import { hostError, type HostError, type QuotaName } from "@stackforge/contracts/host-api";

const WHAT: Record<QuotaName, string> = {
  requests_per_person: "requests per minute for one person",
  requests: "requests per minute",
  visits: "requests of visitors in 24 hours",
  http_calls: "calls outside in 24 hours",
  mail_recipients: "mail recipients in 24 hours",
  jobs: "jobs in 24 hours",
  compute_seconds: "seconds of compute() in 24 hours",
  database_bytes: "of database",
  file_bytes: "of files",
};

/** `2147483648` as `2 GB` (binary units, as the manifest writes them), one decimal at most. */
function sizeText(bytes: number): string {
  let size = bytes;
  let unit = "bytes";
  for (const next of ["KB", "MB", "GB"]) {
    if (size < 1024) break;
    size /= 1024;
    unit = next;
  }
  return `${Math.floor(size * 10) / 10} ${unit}`;
}

export const quotaText = (name: QuotaName, limit: number): string =>
  `${name === "database_bytes" || name === "file_bytes" ? sizeText(limit) : limit} ${WHAT[name]}`;

/** A quota is reached. `retryAfter`: when it is counted over time, the seconds to wait. */
export const quotaRefusal = (name: QuotaName, limit: number, retryAfter?: number): HostError =>
  retryAfter === undefined
    ? hostError(
        "too_large",
        `This app is full: it keeps at most ${quotaText(name, limit)}. Reading and deleting still work.`,
      )
    : hostError("rate_limited", `This app is limited to ${quotaText(name, limit)}.`, {
        retry_after: retryAfter,
      });
