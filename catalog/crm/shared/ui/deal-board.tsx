// The deals by stage: a card dropped in a column moves the deal there.
import { Avatar } from "@stackforge/ui/avatar";
import { Board } from "@stackforge/ui/blocks/board";

import type { Deal } from "./api.ts";
import { useChanges } from "./changes.ts";
import { Face, ic, StageMark, STEP_ICON, When } from "./parts.tsx";
import { useCrm } from "./store.tsx";
import type { Peek } from "./use-peek.ts";

function DealCard({ deal }: { deal: Deal }) {
  const { money, setup } = useCrm();
  const { step } = deal;
  const due = step !== null && step.dueOn !== null && step.dueOn <= setup.today;
  return (
    <>
      <span className="c-card-co">
        <Avatar name={deal.company.name} size={16} />
        <span className="c-cut">{deal.company.name}</span>
      </span>
      <span className="fg-kb-card-t">{deal.name}</span>
      <span className="c-card-b">
        <b>{money(deal.value)}</b>
        <When deal={deal} />
        <Face id={deal.ownerId} />
      </span>
      {due ? (
        <span className="c-card-step">
          {ic(STEP_ICON[step.kind])}
          <span className="c-cut">{step.title}</span>
        </span>
      ) : null}
    </>
  );
}

export function DealBoard(props: { rows: readonly Deal[]; peek: Peek }) {
  const { setup, money, can, setCreating } = useCrm();
  const { move } = useChanges();
  const { rows, peek } = props;
  const inStage = (id: string) => rows.filter((deal) => deal.stageId === id);
  const drop = (id: string, stageId: string, index: number) => {
    const deal = rows.find((d) => d.id === id);
    const others = inStage(stageId).filter((d) => d.id !== id);
    if (!deal) return;
    const was = inStage(deal.stageId).findIndex((d) => d.id === id);
    if (deal.stageId === stageId && was === index) return;
    void move([deal], stageId, others[index]?.id ?? null);
  };
  return (
    <div className="c-board">
      <Board<Deal>
        idOf={(deal) => deal.id}
        card={(deal) => <DealCard deal={deal} />}
        open={peek.id}
        onOpen={(id) =>
          peek.open(
            id,
            setup.stages.flatMap((stage) => inStage(stage.id).map((deal) => deal.id)),
          )
        }
        {...(can.write ? { onMove: drop } : {})}
        columns={setup.stages.map((stage) => {
          const items = inStage(stage.id);
          const sum = items.reduce((total, deal) => total + deal.value, 0);
          return {
            id: stage.id,
            label: stage.name,
            glyph: (
              <>
                <StageMark stage={stage} />
                <span className="c-colsum">{items.length ? money(sum) : ""}</span>
              </>
            ),
            items,
            ...(stage.end === null && can.write
              ? { onAdd: () => setCreating({ kind: "deal", stageId: stage.id }) }
              : {}),
          };
        })}
      />
    </div>
  );
}
