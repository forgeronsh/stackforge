// The files of a message being written: sent as soon as they are chosen, named in the box.
import { uploadFile, useAction } from "@stackforge/sdk/pages";
import { useState } from "react";

import { useDesk } from "../../../shared/ui/desk.tsx";
import type { attachFile } from "../actions/attach-file.action.ts";
import type { SentFile } from "./drafts.ts";

const MOST = 10 * 1024 * 1024;

export function useFiles(onSent: (file: SentFile) => void) {
  const desk = useDesk();
  const { run } = useAction<typeof attachFile>("tickets.attach");
  const [sending, setSending] = useState<string[]>([]);

  const send = async (file: File) => {
    setSending((s) => [...s, file.name]);
    const sent = await desk.attempt(async () => {
      if (file.size > MOST) throw new Error(`${file.name} is over 10 MB`);
      const { key, name, upload } = await run({
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
      });
      await uploadFile(upload as Parameters<typeof uploadFile>[0], file);
      return { key, name };
    });
    setSending((s) => s.toSpliced(s.indexOf(file.name), 1));
    if (sent) onSent(sent);
  };
  return {
    sending,
    add: (files: Iterable<File>) => {
      for (const file of files) void send(file);
    },
  };
}
