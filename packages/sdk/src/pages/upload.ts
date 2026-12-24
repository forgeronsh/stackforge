import type { FileUpload } from "../context.ts";
import { ApiError } from "./client.ts";

export interface UploadProgress {
  /** Bytes the server has, or that are on their way to it. */
  sent: number;
  total: number;
}

export interface UploadFileOptions {
  onProgress?: (progress: UploadProgress) => void;
  /** Stops the upload; the parts that arrived stay, for a later call to go on from. */
  signal?: AbortSignal;
  /** How many parts travel at once; default 4. */
  parallel?: number;
  /** How many times a part that did not arrive is sent again; default 5. */
  retries?: number;
  /** Replaces the browser's own requests: `app.fetch` of `testApp`, in a test. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

interface Answer {
  status: number;
  body: any;
}

type Send = (
  method: string,
  url: string,
  body: Blob | null,
  signal: AbortSignal,
  sent: (bytes: number) => void,
) => Promise<Answer>;

const stopped = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The upload was stopped.", "AbortError");

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** `fetch` cannot say how much of a body has left: a browser's XMLHttpRequest does. */
const byXhr: Send = (method, url, body, signal, sent) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(stopped(signal));
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const settle = (end: () => void) => () => {
      signal.removeEventListener("abort", abort);
      end();
    };
    xhr.open(method, url);
    xhr.upload.onprogress = (event) => sent(event.loaded);
    xhr.onload = settle(() => resolve({ status: xhr.status, body: parsed(xhr.responseText) }));
    xhr.onerror = settle(() => reject(new TypeError("The server could not be reached.")));
    xhr.onabort = settle(() => reject(stopped(signal)));
    signal.addEventListener("abort", abort);
    xhr.send(body);
  });

const byFetch =
  (fetcher: NonNullable<UploadFileOptions["fetch"]>): Send =>
  async (method, url, body, signal) => {
    const response = await fetcher(url, {
      method,
      signal,
      ...(body === null ? {} : { body, headers: { "content-length": String(body.size) } }),
    });
    return { status: response.status, body: parsed(await response.text()) };
  };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(stopped(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });

const refusal = ({ status, body }: Answer) =>
  new ApiError(
    body?.error?.code ?? "INTERNAL",
    body?.error?.message ?? "The upload failed.",
    status,
  );

/**
 * Sends a file to the upload an action opened with `ctx.files.upload`, in parts, several at once.
 * Cut halfway (the network, a closed page), the same call with the same file goes on from what
 * arrived, as long as the upload has not expired. Resolves once the file is in place.
 */
export async function uploadFile(
  upload: Pick<FileUpload, "url" | "size" | "partSize">,
  file: Blob,
  options: UploadFileOptions = {},
): Promise<{ key: string; size: number; etag: string }> {
  if (file.size !== upload.size)
    throw new TypeError(
      `This upload is for a file of ${upload.size} bytes, and this one has ${file.size}.`,
    );
  const send = options.fetch === undefined ? byXhr : byFetch(options.fetch);
  const retries = options.retries ?? 5;
  // The first part that fails for good stops the others.
  const stop = new AbortController();
  const outside = () => stop.abort(stopped(options.signal!));
  if (options.signal?.aborted) outside();
  options.signal?.addEventListener("abort", outside, { once: true });

  const travelling = new Map<number, number>();
  let done = 0;
  const tell = () => {
    let sent = done;
    for (const bytes of travelling.values()) sent += bytes;
    options.onProgress?.({ sent: Math.min(sent, upload.size), total: upload.size });
  };

  const ask = async (
    method: string,
    query = "",
    body: Blob | null = null,
    sent: (bytes: number) => void = () => undefined,
  ): Promise<any> => {
    for (let attempt = 0; ; attempt += 1) {
      if (stop.signal.aborted) throw stopped(stop.signal);
      let answer: Answer | undefined;
      let failure: unknown;
      try {
        answer = await send(method, upload.url + query, body, stop.signal, sent);
      } catch (error) {
        if (stop.signal.aborted) throw stopped(stop.signal);
        failure = error;
      }
      if (answer !== undefined && answer.status < 300) return answer.body;
      // What the server refuses once it refuses again; the rest may pass.
      const again =
        answer === undefined || answer.status >= 500 || [408, 429].includes(answer.status);
      if (!again || attempt >= retries) throw answer === undefined ? failure : refusal(answer);
      sent(0);
      await wait(Math.min(500 * 2 ** attempt, 15_000) * (0.5 + Math.random() / 2), stop.signal);
    }
  };

  try {
    const { upload: state } = await ask("GET");
    if (!state.complete) {
      const { partSize } = upload;
      const sizeOf = (part: number) => Math.min(partSize, file.size - (part - 1) * partSize);
      const received = new Set<number>(state.received);
      const left: number[] = [];
      for (let part = 1; (part - 1) * partSize < file.size; part += 1)
        if (received.has(part)) done += sizeOf(part);
        else left.push(part);
      tell();
      const sender = async () => {
        for (let part = left.shift(); part !== undefined; part = left.shift()) {
          const number = part;
          const start = (number - 1) * partSize;
          const piece = file.slice(start, start + partSize);
          await ask("PUT", `?part=${number}`, piece, (bytes) => {
            travelling.set(number, Math.min(bytes, piece.size));
            tell();
          });
          travelling.delete(number);
          done += piece.size;
          tell();
        }
      };
      const senders = Array.from({ length: Math.max(1, options.parallel ?? 4) }, sender);
      try {
        await Promise.all(senders);
      } catch (error) {
        stop.abort(error);
        await Promise.allSettled(senders);
        throw error;
      }
    }
    const { object } = await ask("POST");
    return { key: object.key, size: object.size, etag: object.etag };
  } finally {
    options.signal?.removeEventListener("abort", outside);
  }
}
