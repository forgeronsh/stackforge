// Where the person is signed in, with a way to end what they no longer use.
import { page } from "@stackforge/sdk";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { useToast } from "@stackforge/ui/overlays";

import { ago, methodName, signOutOthers, signOutSession } from "../../../../shared/ui/account.ts";
import { AccountFrame, Row } from "../../../../shared/ui/frame.tsx";
import { AccountState, useAccount } from "../../../../shared/ui/use-account.tsx";

function List() {
  const { data, error, busy, run } = useAccount();
  const toast = useToast();
  if (!data) return <AccountState error={error} />;
  const now = Date.now() / 1000;
  const end = (task: () => Promise<void>, title: string) =>
    run(task, () => toast.add({ title, type: "success" }));
  return (
    <>
      {error ? <AccountState error={error} /> : null}
      <p className="hub-lead">Ending a session signs that browser out of every app.</p>
      <div>
        {data.sessions.map((session) => (
          <Row
            key={session.id}
            title={methodName(session.method)}
            help={[
              `Signed in ${ago(session.created, now)}, last used ${ago(session.lastUsed, now)}`,
              session.apps.join(", "),
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {session.current ? (
              <Badge tone="success" variant="plain" dot>
                This browser
              </Badge>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => end(() => signOutSession(session.id), "That browser is signed out")}
              >
                Sign out
              </Button>
            )}
          </Row>
        ))}
      </div>
      {data.sessions.length > 1 ? (
        <div>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => end(() => signOutOthers(), "Signed out everywhere else")}
          >
            Sign out everywhere else
          </Button>
        </div>
      ) : null}
    </>
  );
}

const Sessions = () => (
  <AccountFrame title="Sessions">
    <List />
  </AccountFrame>
);

export const sessions = page(
  { name: "sessions", path: "/account/sessions", title: "Sessions", access: "read" },
  Sessions,
);
