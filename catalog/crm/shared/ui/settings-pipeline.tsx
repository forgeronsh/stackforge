// The stages, what the team aims for, and why a deal is lost.
import { Delete02Icon, XIcon } from "@forgeron/icons";
import { Chip } from "@stackforge/ui/chip";
import { IconButton } from "@stackforge/ui/identity";
import { SelectMenu } from "@stackforge/ui/overlays";
import { MoneyInput } from "@stackforge/ui/pickers";
import {
  Sortable,
  SortableDropIndicator,
  SortableHandle,
  SortableItem,
} from "@stackforge/ui/sortable";
import { useState } from "react";

import type { InputOf } from "@stackforge/sdk/pages";
import type { saveStage } from "../../modules/pipeline/index.ts";
import type { Setup, Stage } from "./api.ts";
import { Ask } from "./ask.tsx";
import { Inline } from "./fields.tsx";
import { plural, quarterText } from "./format.ts";
import { ic, StageMark } from "./parts.tsx";
import { Setting, useSave } from "./settings.tsx";
import { useCrm } from "./store.tsx";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "SEK", "NOK", "DKK", "PLN", "CZK"];

function Stages() {
  const { setup, act, say } = useCrm();
  const open = setup.stages.filter((stage) => stage.end === null);
  // The order dropped, until the server gives it back.
  const [order, setOrder] = useState<readonly string[] | null>(null);
  const at = (stage: Stage) => order?.indexOf(stage.id) ?? 0;
  const shown = order ? [...open].sort((a, b) => at(a) - at(b)) : open;
  const edit = (stageId: string, set: Omit<InputOf<typeof saveStage>, "stageId">) =>
    void act("pipeline.saveStage", { stageId, ...set }, { ids: [stageId], set });
  const reorder = async (stages: readonly Stage[]) => {
    const stageIds = stages.map((stage) => stage.id);
    setOrder(stageIds);
    if (!(await act("pipeline.orderStages", { stageIds }))) setOrder(null);
  };
  const remove = async (stage: Stage) => {
    const done = await act("records.removeStage", { stageId: stage.id });
    if (!done) return;
    const { dealIds, to } = done;
    const moved = dealIds.length
      ? `, ${plural(dealIds.length, "deal")} moved to ${setup.stages.find((s) => s.id === to)?.name ?? to}`
      : "";
    say(`${stage.name} deleted${moved}`, () =>
      act("records.restoreStage", { stageId: stage.id, dealIds }),
    );
  };
  return (
    <section className="fg-ap-sec">
      <div className="c-stagehead">
        <h2>Stages</h2>
        <span>Odds</span>
        <span>Not moving after</span>
      </div>
      <Sortable<Stage>
        items={shown}
        handle
        label="Stages"
        getLabel={(stage) => stage.name}
        onReorder={(next) => void reorder(next)}
        className="c-stages"
      >
        {(stage: Stage) => (
          <SortableItem id={stage.id} key={stage.id} className="c-stage">
            <SortableDropIndicator />
            <SortableHandle />
            <StageMark stage={stage} />
            <Inline
              label="Name of the stage"
              required
              value={stage.name}
              onSave={(name) => edit(stage.id, { name })}
            />
            <span className="c-pct">
              <Inline
                label={`Odds of ${stage.name}`}
                required
                numeric={{ min: 0, max: 100 }}
                value={String(stage.odds)}
                onSave={(odds) => edit(stage.id, { odds: Number(odds) })}
              />
              %
            </span>
            <span className="c-pct">
              <Inline
                label={`Days before a deal in ${stage.name} is not moving`}
                required
                numeric={{ min: 1, max: 365 }}
                value={String(stage.stall)}
                onSave={(stall) => edit(stage.id, { stall: Number(stall) })}
              />
              days
            </span>
            <IconButton
              icon={Delete02Icon}
              label={`Delete ${stage.name}`}
              size="sm"
              disabled={open.length < 2}
              onClick={() => void remove(stage)}
            />
          </SortableItem>
        )}
      </Sortable>
      <Ask label="Add a stage" onAdd={(name) => void act("pipeline.saveStage", { name })} />
    </section>
  );
}

function Target({ quarter }: { quarter: Setup["targets"][number] }) {
  const { setup, act } = useCrm();
  const { currency } = setup.settings;
  const [draft, setDraft] = useState<{ amount: number | null } | null>(null);
  const save = () => {
    if (draft && draft.amount !== quarter.amount)
      void act("pipeline.setTarget", { quarter: quarter.id, amount: draft.amount }).then(() =>
        setDraft(null),
      );
    else setDraft(null);
  };
  return (
    <MoneyInput
      className="c-target"
      label={`Target of ${quarterText(quarter.id)}`}
      currencies={[currency]}
      value={{ amount: (draft ?? quarter).amount, currency }}
      onChange={({ amount }) => setDraft({ amount })}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

export function PipelineSettings() {
  const { setup } = useCrm();
  const save = useSave();
  const { reasons, currency } = setup.settings;
  return (
    <>
      <Stages />
      <section className="fg-ap-sec">
        <h2 className="fg-ap-sec-h">Target of the team</h2>
        {setup.targets.map((quarter, i) => (
          <Setting
            key={quarter.id}
            name={quarterText(quarter.id)}
            help={
              i === 0 ? "What the team wants to win this quarter" : "The same until you change it"
            }
          >
            <Target quarter={quarter} />
          </Setting>
        ))}
        <Setting name="Currency" help="Of every amount. Changing it converts nothing.">
          <SelectMenu
            label="Currency"
            value={currency}
            onChange={(value) => value && save({ currency: value })}
            options={[...new Set([currency, ...CURRENCIES])].map((c) => ({ value: c, label: c }))}
          />
        </Setting>
      </section>
      <section className="fg-ap-sec">
        <h2 className="fg-ap-sec-h">Reasons a deal is lost</h2>
        <div className="c-tags">
          {reasons.map((reason) => (
            <Chip key={reason}>
              {reason}
              <button
                type="button"
                className="c-chipx"
                aria-label={`Remove ${reason}`}
                onClick={() => save({ reasons: reasons.filter((r) => r !== reason) })}
              >
                {ic(XIcon)}
              </button>
            </Chip>
          ))}
          <Ask label="Add a reason" onAdd={(reason) => save({ reasons: [...reasons, reason] })} />
        </div>
      </section>
    </>
  );
}
