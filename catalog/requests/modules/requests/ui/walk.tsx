// Going through a list of requests one by one: the bar on top of the reader and of the side
// panel, with J and K, and Escape to close.
import { ArrowDown01Icon, Cancel01Icon, FullScreenIcon } from "@forgeron/icons";
import { navigate } from "@stackforge/sdk/pages";
import { IconButton } from "@stackforge/ui/identity";
import { useEffect, type ReactNode } from "react";

import { busy } from "../../../shared/ui/frame.tsx";
import type { Found } from "./checks.tsx";
import { RequestView } from "./request-view.tsx";

export type Listed = Found["request"];

export function useWalk(
  list: readonly Listed[],
  id: string | undefined,
  to: (id: string) => void,
  close: () => void,
) {
  const at = list.findIndex((r) => r.id === id);
  const prev = at > 0 ? list[at - 1] : undefined;
  const next = at >= 0 ? list[at + 1] : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy(e) || id === undefined) return;
      if (e.key === "j" && next) to(next.id);
      if (e.key === "k" && prev) to(prev.id);
      if (e.key === "Escape") close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  return { prev, next };
}

interface WalkProps {
  request: Listed;
  prev: Listed | undefined;
  next: Listed | undefined;
  to: (id: string) => void;
  start?: ReactNode;
  end?: ReactNode;
}
export function Walk({ request, prev, next, to, start, end }: WalkProps) {
  return (
    <div className="fg-ap-bar">
      {start}
      <span className="fg-ap-bar-id">{request.num}</span>
      <span className="fg-ap-end">
        <IconButton
          icon={ArrowDown01Icon}
          className="rq-up"
          size="sm"
          label="Previous (K)"
          disabled={!prev}
          onClick={() => prev && to(prev.id)}
        />
        <IconButton
          icon={ArrowDown01Icon}
          size="sm"
          label="Next (J)"
          disabled={!next}
          onClick={() => next && to(next.id)}
        />
        <IconButton
          icon={FullScreenIcon}
          size="sm"
          label="Open the page"
          onClick={() => navigate(`/r/${request.id}`)}
        />
        {end}
      </span>
    </div>
  );
}

/** The side panel of a list, at `base?open=<id>`. */
export function Panel({ base, list, id }: { base: string; list: readonly Listed[]; id: string }) {
  const to = (next: string) => navigate(`${base}?open=${next}`, { replace: true });
  const close = () => navigate(base, { replace: true });
  const { prev, next } = useWalk(list, id, to, close);
  const request = list.find((r) => r.id === id);
  if (!request) return null;
  return (
    <aside className="fg-ap-side" aria-label={request.title}>
      <Walk
        request={request}
        prev={prev}
        next={next}
        to={to}
        end={<IconButton icon={Cancel01Icon} size="sm" label="Close (Esc)" onClick={close} />}
      />
      <RequestView key={id} id={id} />
    </aside>
  );
}
