/** The `blob.*` ops of host-api/1 on a FileStore, with the limits of the manifest. */
import { hostError, limits } from "@stackforge/contracts/host-api";

import { fromBase64, toBase64 } from "./bytes.ts";
import { Failure } from "./failure.ts";
import { typeAccepted, type FileInfo, type FileLimits, type FileStore } from "./files.ts";

const object = (info: FileInfo) => ({ ...info });

/** Refuses a file over the size or of a type the app did not declare. */
export function checkFile(
  limit: FileLimits | undefined,
  size: number,
  contentType: string | undefined,
): void {
  if (limit === undefined) return;
  if (size > limit.maxBytes)
    throw new Failure(
      hostError(
        "too_large",
        `This file is ${size} bytes: the app accepts at most ${limit.maxBytes} bytes.`,
      ),
    );
  if (!typeAccepted(limit.types, contentType))
    throw new Failure(
      hostError(
        "constraint_failed",
        `The file type \`${contentType ?? "application/octet-stream"}\` is not accepted by this app.`,
      ),
    );
}

export async function fileOp(
  store: FileStore,
  limit: FileLimits | undefined,
  op: string,
  resource: string,
  a: Record<string, unknown>,
): Promise<unknown> {
  const key = a.key as string;
  switch (op) {
    case "blob.head":
      return { object: await store.head(resource, key) };
    case "blob.get": {
      const found = await store.get(
        resource,
        key,
        a.range as { offset: number; length?: number } | undefined,
        limits.blob_read_bytes,
      );
      return found === null
        ? { object: null, body: null }
        : { object: object(found.info), body: toBase64(found.body) };
    }
    case "blob.put": {
      const body = fromBase64(a.body as string);
      if (body.length > limits.blob_json_bytes)
        throw new Failure(
          hostError(
            "too_large",
            "Send a file this large in parts (blob.upload), or hand out an address (blob.url).",
          ),
        );
      return putFile(store, limit, resource, key, body, a);
    }
    case "blob.delete":
      return { deleted: await store.delete(resource, a.keys as string[]) };
    default:
      return store.list(resource, {
        prefix: a.prefix as string,
        ...(a.delimiter === undefined ? {} : { delimiter: a.delimiter as string }),
        cursor: a.cursor as string | null,
        limit: a.limit as number,
      });
  }
}

/** A write, once its size and type are checked. */
export async function putFile(
  store: FileStore,
  limit: FileLimits | undefined,
  resource: string,
  key: string,
  body: Uint8Array,
  a: Record<string, unknown>,
): Promise<{ object: FileInfo }> {
  checkFile(limit, body.length, a.content_type as string | undefined);
  const saved = await store.put(resource, {
    key,
    body,
    contentType: (a.content_type as string | undefined) ?? null,
    metadata: (a.metadata as Record<string, string> | undefined) ?? {},
    ...(a.if_match === undefined ? {} : { ifMatch: a.if_match as string }),
    ...(a.if_none_match === "*" ? { ifNoneMatch: "*" as const } : {}),
  });
  if (saved === null)
    throw new Failure(
      hostError(
        "precondition_failed",
        a.if_none_match === "*"
          ? `The blob \`${key}\` already exists.`
          : `The blob \`${key}\` does not have the etag given in if_match.`,
      ),
    );
  return { object: object(saved) };
}
