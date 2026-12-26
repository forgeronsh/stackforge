// The person's account as its pages read it: loaded once per page, read again after a change.
import { Skeleton } from "@stackforge/ui/skeleton";
import { useCallback, useEffect, useState } from "react";

import { loadAccount, type Account } from "./account.ts";

export function useAccount() {
  const [data, setData] = useState<Account | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    loadAccount().then(setData, setError);
  }, []);
  useEffect(reload, [reload]);
  /** Runs a change, then reads the account again; `done` only when it worked. */
  const run = (task: () => Promise<void>, done: () => void) => {
    setBusy(true);
    setError(null);
    task()
      .then(() => {
        done();
        reload();
      }, setError)
      .finally(() => setBusy(false));
  };
  return { data, error, busy, run, reload };
}

/** While the account comes, or what went wrong. */
export function AccountState(props: { error: Error | null }) {
  if (props.error)
    return (
      <p className="fg-ws-error" role="alert">
        {props.error.message}
      </p>
    );
  return (
    <div aria-busy="true">
      {[200, 260, 160].map((width) => (
        <div key={width} className="hub-set">
          <Skeleton width={width} height={14} />
        </div>
      ))}
    </div>
  );
}
