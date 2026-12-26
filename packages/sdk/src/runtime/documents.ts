import type { Documents } from "../context.ts";
import { infoOf, type HostFile } from "./files.ts";
import { MAIN, type HostSession } from "./host.ts";
import { markupOf } from "./markup.ts";

/** `ctx.documents`, on host-api/1. */
export function documentsOf(session: HostSession): Documents {
  return {
    pdf: async (document, { save, header, footer, attachments = [], ...options }) => {
      const body = await markupOf(document);
      const top = header === undefined ? undefined : await markupOf(header);
      const bottom = footer === undefined ? undefined : await markupOf(footer);
      const images = [body, top, bottom].flatMap((part) => [...(part?.images ?? [])]);
      const { object } = await session.call<{ object: HostFile }>("blob.pdf", MAIN, {
        ...options,
        to: save,
        html: body.html,
        ...(top === undefined ? {} : { header: top.html }),
        ...(bottom === undefined ? {} : { footer: bottom.html }),
        images: [...new Set(images)],
        attachments: attachments.map(({ filename, contentType, ...file }) => ({
          ...file,
          name: filename,
          content_type: contentType,
        })),
      });
      return infoOf(object);
    },
  };
}
