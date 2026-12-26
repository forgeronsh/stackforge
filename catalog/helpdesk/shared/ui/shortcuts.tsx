import { Dialog } from "@stackforge/ui/dialog";
import { Kbd } from "@stackforge/ui/marks";

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = mac ? "⌘" : "Ctrl";

/** "⌘↵" on a Mac, "Ctrl ↵" elsewhere: for the menus. */
export const SEND_AND_SOLVE = mac ? "⇧⌘↵" : "Ctrl ⇧ ↵";

const SHORTCUTS: Array<[string, string[]]> = [
  ["Next or previous ticket", ["J", "K"]],
  ["Reply", ["R"]],
  ["Note for the team", ["N"]],
  ["Saved replies", ["/"]],
  ["Send", [MOD, "↵"]],
  ["Send and solve", ["⇧", MOD, "↵"]],
  ["Solve or reopen", ["E"]],
  ["Snooze until tomorrow", ["S"]],
  ["Assign to me", ["I"]],
  ["Select", ["X"]],
  ["New ticket", ["C"]],
  ["Hide the details", ["]"]],
  ["These shortcuts", ["?"]],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Shortcuts" onClose={onClose}>
      <dl className="hd-keys">
        {SHORTCUTS.map(([name, keys]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
