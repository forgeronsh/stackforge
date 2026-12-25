import { hostError } from "@stackforge/contracts/host-api";
import { Failure, outsideFetch, type Outside } from "@stackforge/host-core";

/** What an address answers: a response, a function of the request, or an address that fails. */
export type Answer =
  | Response
  | Down
  | ((request: Request) => Response | Down | Promise<Response | Down>);

/** A call the app made outside, once the host let it through. */
export interface OutsideCall {
  method: string;
  url: string;
  headers: Headers;
  /** The body as text. */
  body: string;
  /** The body, read as JSON. */
  json(): any;
}

/** An address that does not answer. */
class Down {
  readonly kind: "unavailable" | "timeout";
  constructor(kind: "unavailable" | "timeout") {
    this.kind = kind;
  }
}

/** An address that cannot be reached, or that answers too late. */
export const down = (kind: "unavailable" | "timeout" = "unavailable"): Down => new Down(kind);

/** An answer in JSON. */
export const json = (value: unknown, init?: ResponseInit): Response => Response.json(value, init);

/** An answer with a status, and a text when it needs one. */
export const status = (code: number, text?: string, init?: ResponseInit): Response =>
  new Response(text ?? null, { ...init, status: code });

interface Route {
  pattern: string;
  method: string | null;
  address: RegExp;
  /** The pattern looks at the query too. */
  query: boolean;
  answers: readonly Answer[];
  next: number;
}

/** `[METHOD ]host[/path]`, where `*` stands for anything; without a path, the whole host. */
function parse(pattern: string): Pick<Route, "method" | "address" | "query"> {
  const found = /^(?:([A-Z]+) +)?(?:https?:\/\/)?([^\s/]+)(\/\S*)?$/.exec(pattern);
  if (found === null)
    throw new TypeError(
      `\`${pattern}\` is no address: write \`api.example.com/path\`, or \`POST api.example.com/*\`.`,
    );
  const [, method = null, host = "", path = "/*"] = found;
  const source = `${host.toLowerCase()}${path}`
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return { method, address: new RegExp(`^${source}$`), query: path.includes("?") };
}

/** The outside of a test: what each address answers, and what the app asked. */
export class World {
  readonly calls: OutsideCall[] = [];
  #routes: Route[] = [];
  readonly #otherwise: ((url: string, init: RequestInit) => Response | Promise<Response>) | null;

  constructor(
    answers: Readonly<Record<string, Answer | readonly Answer[]>> = {},
    otherwise: ((url: string, init: RequestInit) => Response | Promise<Response>) | null = null,
  ) {
    this.#otherwise = otherwise;
    for (const [pattern, answer] of Object.entries(answers).reverse()) this.reply(pattern, answer);
  }

  /**
   * What an address answers from now on, before what was said earlier. Several answers are given
   * one after the other; the last one stays.
   */
  reply(pattern: string, answer: Answer | readonly Answer[]): void {
    const answers: readonly Answer[] = Array.isArray(answer)
      ? (answer as readonly Answer[])
      : [answer as Answer];
    if (answers.length === 0) throw new TypeError(`\`${pattern}\` has no answer.`);
    this.#routes = [
      { pattern, ...parse(pattern), answers, next: 0 },
      ...this.#routes.filter((r) => r.pattern !== pattern),
    ];
  }

  readonly outside: Outside = outsideFetch(async (url, init) => {
    const request = new Request(url, init);
    const body = await request.clone().text();
    this.calls.push({
      method: request.method,
      url,
      headers: request.headers,
      body,
      json: () => JSON.parse(body) as unknown,
    });
    const { host, pathname, search } = new URL(url);
    const route = this.#routes.find(
      (r) =>
        (r.method === null || r.method === request.method) &&
        r.address.test(`${host}${pathname}${r.query ? search : ""}`),
    );
    if (route === undefined) {
      if (this.#otherwise !== null) return this.#otherwise(url, init);
      throw new Failure(
        hostError(
          "unavailable",
          `No answer is prepared for ${request.method} ${url}: add it to \`http\` in testApp.`,
        ),
      );
    }
    const answer = route.answers[Math.min(route.next, route.answers.length - 1)]!;
    route.next += 1;
    const given = typeof answer === "function" ? await answer(request) : answer;
    if (given instanceof Down)
      throw new Failure(
        hostError(
          given.kind,
          given.kind === "timeout"
            ? `\`${host}\` did not answer in time.`
            : `\`${host}\` cannot be reached.`,
        ),
      );
    // A response is read once: what the test wrote stays whole for the next call.
    return given.clone();
  });
}
