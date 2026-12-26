// What follows the last yes: someone is told, or someone has something to do before it is over.
import { Add01Icon, Delete02Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";

import type { AfterValue, Who } from "../../../shared/flow/flow.ts";
import { freshId } from "./fresh-id.ts";
import { whoOptions } from "./rules-editor.tsx";

const MAX_AFTER = 8;

interface AfterEditorProps {
  after: readonly AfterValue[];
  change: (after: AfterValue[]) => void;
}

export function AfterEditor({ after, change }: AfterEditorProps) {
  const edit = (id: string, part: Partial<AfterValue>) =>
    change(after.map((a) => (a.id === id ? { ...a, ...part } : a)));
  return (
    <div className="rq-fields">
      <p className="fg-muted">Once the last person approves, all of this starts at once.</p>
      {after.map((a, i) => (
        <div key={a.id} className="rq-field">
          <span className="rq-rule-n">{i + 1}</span>
          <SelectMenu
            label="Who"
            variant="chip"
            value={a.who}
            onChange={(who) => who && edit(a.id, { who: who as Who })}
            options={whoOptions}
          />
          <SelectMenu
            label="What for"
            variant="chip"
            value={a.kind}
            onChange={(kind) => edit(a.id, { kind: kind === "tell" ? "tell" : "do" })}
            options={[
              { value: "do", label: "has to do" },
              { value: "tell", label: "is told" },
            ]}
          />
          <span className="rq-names">
            <input
              data-rest=""
              aria-label="What"
              maxLength={120}
              value={a.text}
              onChange={(e) => edit(a.id, { text: e.currentTarget.value })}
            />
          </span>
          <IconButton
            icon={Delete02Icon}
            size="sm"
            label={`Remove ${a.text}`}
            onClick={() => change(after.filter((x) => x.id !== a.id))}
          />
        </div>
      ))}
      {after.length < MAX_AFTER ? (
        <span className="rq-add">
          <Button
            size="sm"
            onClick={() =>
              change([...after, { id: freshId("a"), kind: "do", who: "office", text: "Order it" }])
            }
          >
            <Icon icon={Add01Icon} size={12} variant="mono" />
            Add something
          </Button>
        </span>
      ) : null}
    </div>
  );
}
