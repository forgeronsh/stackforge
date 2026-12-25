// Files to and from the store: what a page sends, and what it opens or saves.
import { query, uploadFile } from "@stackforge/sdk/pages";

export const FILES = ".pdf,.png,.jpg,.jpeg";
export const MAX = 25 * 1024 * 1024;

export type FileKind = "application/pdf" | "image/png" | "image/jpeg";
export const about = (file: File) => ({ size: file.size, contentType: file.type as FileKind });

export const send = (file: File, to: { url: string; size: number; partSize: number }) =>
  uploadFile(to, file);

/** Opens a file in a tab of its own: opened at the click, or the browser would refuse it. */
export function openFile(name: string, id: string, refused: (error: unknown) => void): void {
  const tab = window.open("", "_blank");
  query<{ readonly __result?: { url: string } }>(name, { id }).then(
    ({ url }) => {
      if (tab) tab.location.href = url;
      else window.location.href = url;
    },
    (error: unknown) => {
      tab?.close();
      refused(error);
    },
  );
}

export function save(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
