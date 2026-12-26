import { useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { cx } from "../cx";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "../sheet";

/** The width under which the workspace is drawn for a phone (workspace.css). */
const PHONE = "(max-width: 760px)";

function watchPhone(changed: () => void): () => void {
  const media = window.matchMedia?.(PHONE);
  media?.addEventListener("change", changed);
  return () => media?.removeEventListener("change", changed);
}

/** Whether the workspace is drawn for a phone; `false` on the server. */
function usePhone(): boolean {
  return useSyncExternalStore(
    watchPhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

export interface WorkspacePanelProps {
  /** Names the panel for assistive technology. */
  label: string;
  /** The key that opens it: one element that takes a ref. */
  trigger: ReactElement;
  /** Its width on a computer, in px. */
  width: number;
  side?: "top" | "bottom";
  align?: "start" | "end";
  className?: string;
  /** Following a link of the content closes the panel. */
  children: ReactNode;
}

/** A panel under its key on a computer, a sheet from the bottom on a phone. */
export function WorkspacePanel(props: WorkspacePanelProps) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const content = (
    <div
      className="fg-ws-panel-in"
      onClick={(event) => {
        if ((event.target as Element).closest("a")) setOpen(false);
      }}
    >
      {props.children}
    </div>
  );
  if (phone) {
    return (
      <Sheet open={open} onOpenChange={(next) => setOpen(next)}>
        <SheetTrigger asChild>{props.trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className={cx("fg-ws-panel fg-ws-drawer", props.className)}
        >
          <SheetTitle className="fg-ws-sr">{props.label}</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{props.trigger}</PopoverTrigger>
      <PopoverContent
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        aria-label={props.label}
        className={cx("fg-ws-panel", props.className)}
        style={{ width: props.width }}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}
