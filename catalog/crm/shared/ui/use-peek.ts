// The record open beside a list: a click opens it, arrows go to the next one, Enter opens its page.
import { useEffect, useState } from "react";

import type { Kind } from "./api.ts";
import { BASE, go, useCrm } from "./store.tsx";
import { usePhone } from "./use-phone.ts";

const BUSY =
  "input, textarea, button, a, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]";

export interface Peek {
  id: string | null;
  open(id: string, ids: readonly string[]): void;
  show(id: string): void;
  close(): void;
}

export function usePeek(kind: Kind): Peek {
  const { trail, setTrail } = useCrm();
  const phone = usePhone();
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) return;
    const key = (event: KeyboardEvent) => {
      const busy = event.target instanceof Element && event.target.closest(BUSY);
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (busy && !(event.target as Element).matches("[data-card]")) return;
      if (event.key === "Enter" && !busy && event.target === document.body)
        go(`${BASE[kind]}/${id}`);
      const down = event.key === "ArrowDown" || event.key === "j";
      const up = event.key === "ArrowUp" || event.key === "k";
      const next = down || up ? trail[trail.indexOf(id) + (down ? 1 : -1)] : undefined;
      if (next === undefined) return;
      event.preventDefault();
      setId(next);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [id, kind, trail]);
  return {
    id: phone ? null : id,
    open: (next, ids) => {
      setTrail(ids);
      if (phone) go(`${BASE[kind]}/${next}`);
      else setId((was) => (was === next ? null : next));
    },
    show: setId,
    close: () => setId(null),
  };
}
