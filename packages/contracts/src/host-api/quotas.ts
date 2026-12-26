/**
 * What one app may use on the instance that runs it, and what it used. A rate is counted over a
 * sliding window; a size is what the app keeps now.
 */
import { z } from "zod";

/** Each quota, with its window in seconds; null for a size, in bytes. */
export const quotaWindows = {
  /** Requests of one person: pages, actions, MCP, and bridge calls made for them. */
  requests_per_person: 60,
  requests: 60,
  /**
   * Requests of visitors nobody signed in, at the public address (`public.expose`). At 0 the app
   * has no public address: that is how an admin closes it, while the members go on.
   */
  visits: 86_400,
  /** Calls outside (`http.fetch`). */
  http_calls: 86_400,
  /** Recipients of the mails it sends, whoever they are. */
  mail_recipients: 86_400,
  /** Queue messages, timers and crons handed to the app. Past the quota they wait. */
  jobs: 86_400,
  /** Seconds the computes of the app run, whatever their size. Past the quota they wait. */
  compute_seconds: 86_400,
  database_bytes: null,
  file_bytes: null,
} as const;

export const QuotaName = z.enum(
  Object.keys(quotaWindows) as [keyof typeof quotaWindows, ...(keyof typeof quotaWindows)[]],
);
export type QuotaName = z.infer<typeof QuotaName>;

export const QuotaView = z.strictObject({
  name: QuotaName,
  /** What applies: the admin's setting, else the platform's ceiling; null without a limit. */
  limit: z.int().nonnegative().nullable(),
  /** The most an admin may set here; null when the platform sets none. */
  ceiling: z.int().nonnegative().nullable(),
  /** For `requests_per_person`, the person who asked the most. */
  used: z.int().nonnegative(),
  window_seconds: z.int().positive().nullable(),
});
export type QuotaView = z.infer<typeof QuotaView>;
