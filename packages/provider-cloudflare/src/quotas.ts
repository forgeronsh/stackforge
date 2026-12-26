/**
 * What one app may use on Forgeron Cloud at most: enough for a busy app of a whole Organization,
 * and little enough that an app gone wrong neither slows the others nor runs up a bill. An admin
 * sets less, app by app.
 */
import type { QuotaLimits } from "@stackforge/host-core";

export const CLOUD_QUOTAS: QuotaLimits = {
  requests_per_person: 1_200,
  requests: 6_000,
  visits: 100_000,
  http_calls: 20_000,
  mail_recipients: 500,
  jobs: 50_000,
  compute_seconds: 3_600,
  database_bytes: 2 * 1024 ** 3,
  file_bytes: 20 * 1024 ** 3,
};

/** The apps an admin acts with, and the way to the others: a limit must never lock them out. */
export const UNLIMITED_APPS: readonly string[] = ["forgeron.hub", "forgeron.admin"];
