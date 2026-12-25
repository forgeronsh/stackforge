/**
 * Pictures made smaller (`blob.resize`) by a worker of ours, loaded as the apps are but alone in
 * its isolate: a photo takes tens of megabytes of memory.
 */
import type { HostDeps } from "@stackforge/host-core";
import { pictureWorker, resizeThere } from "@stackforge/host-core/images";

import { prefixOf } from "./files.ts";
import type { Loader } from "./loader.ts";

/** What the host of an app asks; without a loader, it works on no picture. */
export function pictures(
  loader: Loader | undefined,
  bucket: R2Bucket | undefined,
  host: string,
): Pick<HostDeps, "picture"> {
  if (loader === undefined) return {};
  return {
    picture: async (file, ask) => {
      const worker = loader
        .get(pictureWorker.id, async () => ({
          compatibilityDate: "2026-12-01",
          compatibilityFlags: [],
          ...(await pictureWorker.modules()),
          globalOutbound: null,
        }))
        .getEntrypoint();
      // From the bucket, the bytes go straight to it.
      const stored = await bucket?.get(prefixOf(host, file.resource) + file.key);
      return stored
        ? resizeThere(worker, stored.size, stored.body, ask)
        : resizeThere(worker, file.size, await file.read(), ask);
    },
  };
}
