import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
} from "@stackforge/ui/dropdown-menu";

import { snoozes } from "../../../shared/ui/time.ts";
import type { InboxModel } from "./use-inbox.ts";

export function SnoozeItems({ m, numbers }: { m: InboxModel; numbers: readonly number[] }) {
  return (
    <>
      <DropdownMenuLabel>Come back</DropdownMenuLabel>
      {snoozes(m.now).map((x) => (
        <DropdownMenuItem key={x.label} onClick={() => m.snooze(numbers, x.until)}>
          {x.label}
          <DropdownMenuShortcut>{x.hint}</DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem onClick={() => m.snooze(numbers, null)}>
        When they write back
      </DropdownMenuItem>
    </>
  );
}
