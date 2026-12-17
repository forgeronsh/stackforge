/**
 * The client of host-api/1 (C4): how app code reaches the Rust host. Bun and Node take
 * `STACKFORGE_HOST_URL` and `STACKFORGE_HOST_TOKEN` from the environment the host gives the
 * app's process; the launcher of the Local Runtime passes them as `env.host`.
 *
 * `unix:<path>` addresses go through Bun's `fetch(url, { unix })`. Elsewhere (Node, which has no
 * such option, or workerd) give a `fetch` that reaches the socket, or an `http://` address.
 */
import { hostApiBasePath, hostError, type HostReply } from "@stackforge/contracts/host-api";

/** A call as the kernel makes it. */
export interface HostCallInput {
  op: string;
  resource: string | null;
  args: unknown;
  ctx?: { request_id: string; ticket?: string };
}

/** What the SDK and the kernel use: never throws for a refusal of the host. */
export interface HostTransport {
  call(call: HostCallInput): Promise<HostReply>;
}

export interface HostClientOptions {
  /** `unix:/path/to/host.sock` or `http://127.0.0.1:port`. */
  url: string;
  token: string;
  /** A fetch that can reach the address; the global one by default. */
  fetch?: (input: string, init: RequestInit & { unix?: string }) => Promise<Response>;
}

/** Splits an address into the HTTP origin to request and the Unix socket, if any. */
export function hostAddress(url: string): { origin: string; unix?: string } {
  if (url.startsWith("unix:")) return { origin: "http://host", unix: url.slice("unix:".length) };
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return { origin: url.slice(0, end) };
}

export function hostClient(options: HostClientOptions): HostTransport {
  const { origin, unix } = hostAddress(options.url);
  const send = options.fetch ?? (fetch as NonNullable<HostClientOptions["fetch"]>);
  return {
    async call({ op, resource, args, ctx }) {
      let response: Response;
      try {
        response = await send(`${origin}${hostApiBasePath}/${op}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(ctx === undefined ? { resource, args } : { resource, args, ctx }),
          ...(unix === undefined ? {} : { unix }),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          error: hostError("unavailable", `The host cannot be reached: ${reason}`),
        };
      }
      try {
        return (await response.json()) as HostReply;
      } catch {
        return {
          ok: false,
          error: hostError(
            "internal",
            `The host answered ${response.status} without a JSON reply.`,
          ),
        };
      }
    },
  };
}

/** The client of the process's own host, from its environment. */
export function hostClientFromEnv(
  env: Record<string, string | undefined>,
  fetch?: HostClientOptions["fetch"],
): HostTransport {
  const url = env.STACKFORGE_HOST_URL;
  const token = env.STACKFORGE_HOST_TOKEN;
  if (!url || !token) {
    throw new Error(
      "STACKFORGE_HOST_URL and STACKFORGE_HOST_TOKEN are not set: run the app with stackforge dev.",
    );
  }
  return hostClient({ url, token, ...(fetch ? { fetch } : {}) });
}
