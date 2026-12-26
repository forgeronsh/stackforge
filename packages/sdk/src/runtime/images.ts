import type { Images } from "../context.ts";
import { infoOf, type HostFile } from "./files.ts";
import { MAIN, type HostSession } from "./host.ts";

/** `ctx.images`, on host-api/1. */
export function imagesOf(session: HostSession): Images {
  return {
    resize: async (key, { save, ...options }) => {
      const { object, width, height } = await session.call<{
        object: HostFile;
        width: number;
        height: number;
      }>("blob.resize", MAIN, { key, to: save, ...options });
      return { ...infoOf(object), width, height };
    },
  };
}
