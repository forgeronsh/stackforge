import type { getRecord } from "../../modules/records/index.ts";
import { useCached, type RecordData, type Target } from "./api.ts";
import type { Only } from "./activity.tsx";
import { useCrm } from "./store.tsx";

/** A record with what the person just changed. `data` is null when it is gone. */
export function useRecord(on: Target, entries: number, only: Only = "all") {
  const { live } = useCrm();
  const found = useCached<typeof getRecord>("records.get", { on, entries, only });
  const one = <T extends { id: string }>(row: T): T => ({ ...row, ...live([row])[0] });
  const { data } = found;
  // Until the record asked for comes, the last one would lie: nothing is shown on its page.
  const id = data && (data.deal ?? data.person ?? data.company).id;
  const record: RecordData | null | undefined = data && {
    ...data,
    deal: data.deal && one(data.deal),
    person: data.person && one(data.person),
    company: one(data.company),
  };
  return { ...found, data: record, mine: data === null ? !found.stale : id === on.id };
}
