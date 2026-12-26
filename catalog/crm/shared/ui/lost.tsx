// Why a deal is lost, asked once when it enters the last stage: the reports count the answers.
import { Button } from "@stackforge/ui/button";
import { Dialog } from "@stackforge/ui/dialog";
import { Input } from "@stackforge/ui/form";
import { Pills } from "@stackforge/ui/trame-marks";
import { useState } from "react";

import { useChanges } from "./changes.ts";
import { useCrm, type Crm } from "./store.tsx";

export function Lost({ what }: { what: NonNullable<Crm["losing"]> }) {
  const { setup, setLosing } = useCrm();
  const { move } = useChanges();
  const [why, setWhy] = useState("");
  const { deals, stageId } = what;
  const { reasons } = setup.settings;
  const one = deals.length === 1;
  return (
    <Dialog
      title={one ? `Why is ${deals[0]!.name} lost?` : `Why are ${deals.length} deals lost?`}
      onClose={() => setLosing(null)}
      footer={
        <>
          <Button onClick={() => setLosing(null)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!why.trim()}
            onClick={() => {
              setLosing(null);
              void move(deals, stageId, null, why.trim());
            }}
          >
            Mark as lost
          </Button>
        </>
      }
    >
      {reasons.length ? (
        <Pills
          label="Reason"
          className="c-why"
          value={why}
          onChange={setWhy}
          options={reasons.map((reason) => ({ value: reason, label: reason }))}
        />
      ) : (
        <Input
          autoFocus
          aria-label="Reason"
          placeholder="Reason"
          maxLength={60}
          value={why}
          onChange={(event) => setWhy(event.target.value)}
        />
      )}
    </Dialog>
  );
}
