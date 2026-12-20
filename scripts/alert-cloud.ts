/**
 * The 5xx alert of Forgeron Cloud (alert-cloud.yml, every 10 minutes): reads the platform
 * Worker's own request events from the telemetry API and fails when the server errors rise.
 * A failed run is the alert: GitHub mails the people who watch the repository, and the workflow
 * opens (or comments on) an issue.
 *
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... bun scripts/alert-cloud.ts [--minutes 10]
 *
 * Rule: at least MIN_ERRORS server errors in the window AND at least RATE of the requests.
 * Few requests at night must not page anyone for one failed request; a broken deploy fails
 * every request.
 */
export const MIN_ERRORS = 5;
export const RATE = 0.2;

export interface Verdict {
  total: number;
  errors: number;
  alert: boolean;
  worst: string[];
}

/** One request event of the platform Worker, as the telemetry API gives it. */
interface Event {
  $workers?: { event?: { request?: { url?: string }; response?: { status?: number } } };
}

export function judge(events: Event[]): Verdict {
  let total = 0;
  let errors = 0;
  const paths = new Map<string, number>();
  for (const event of events) {
    const status = event.$workers?.event?.response?.status;
    if (typeof status !== "number") continue;
    total += 1;
    if (status < 500) continue;
    errors += 1;
    let where = "?";
    try {
      const url = new URL(event.$workers?.event?.request?.url ?? "");
      where = `${status} ${url.hostname}${url.pathname}`;
    } catch {
      // keep "?"
    }
    paths.set(where, (paths.get(where) ?? 0) + 1);
  }
  const worst = [...paths.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([where, n]) => `${n} x ${where}`);
  return {
    total,
    errors,
    alert: errors >= MIN_ERRORS && errors / Math.max(total, 1) >= RATE,
    worst,
  };
}

async function fetchEvents(token: string, account: string, minutes: number): Promise<Event[]> {
  const to = Date.now();
  const reply = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        queryId: "adhoc",
        timeframe: { from: to - minutes * 60_000, to },
        view: "events",
        limit: 2000,
        parameters: {
          filters: [
            {
              key: "$workers.scriptName",
              operation: "eq",
              type: "string",
              value: "forgeron-cloud",
            },
          ],
        },
      }),
    },
  );
  if (!reply.ok) throw new Error(`telemetry API answered ${reply.status}: ${await reply.text()}`);
  const body = (await reply.json()) as { result?: { events?: { events?: Event[] } } };
  return body.result?.events?.events ?? [];
}

if (import.meta.main) {
  const token = process.env.CLOUDFLARE_API_TOKEN ?? "";
  const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (token === "" || account === "") {
    console.error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are needed.");
    process.exit(2);
  }
  const at = process.argv.indexOf("--minutes");
  const minutes = at === -1 ? 10 : Number(process.argv[at + 1] ?? 10);
  const verdict = judge(await fetchEvents(token, account, minutes));
  console.log(`Last ${minutes} min: ${verdict.errors} server errors in ${verdict.total} requests.`);
  for (const line of verdict.worst) console.log(`  ${line}`);
  if (verdict.alert) {
    console.error("ALERT: the server errors of Forgeron Cloud are above the limit.");
    process.exit(1);
  }
}
