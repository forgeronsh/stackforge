// The versions of an app: the one that waits with what it asks for, the one in use, and the ones
// the server keeps to go back to.
import { useAction, useQuery } from "@stackforge/sdk/pages";
import { Badge } from "@stackforge/ui/badge";
import { Button } from "@stackforge/ui/button";
import { PixelLoader } from "@stackforge/ui/pixel-loader";

import { dayIn, makerOf, type AppView } from "../../../shared/ui/org.ts";
import { Block, LevelBadge, Permissions, Row } from "../../../shared/ui/parts.tsx";
import { useChange } from "../../../shared/ui/shell.tsx";
import type { approveVersion } from "../actions/approve-version.action.ts";
import type { declineVersion } from "../actions/decline-version.action.ts";
import type { rollBack } from "../actions/roll-back.action.ts";
import type { getVersions } from "../queries/get-versions.query.ts";

export function Versions({ app }: { app: AppView }) {
  const change = useChange();
  const versions = useQuery<typeof getVersions>("apps.versions", { app: app.id });
  const approve = useAction<typeof approveVersion>("apps.approve");
  const decline = useAction<typeof declineVersion>("apps.decline");
  const back = useAction<typeof rollBack>("apps.rollback");
  if (!versions.data)
    return versions.error ? (
      <p className="ap-lead">{versions.error.message}</p>
    ) : (
      <div className="ad-wait">
        <PixelLoader label="Loading" />
      </div>
    );
  const { live, waiting, kept } = versions.data;
  const next = waiting?.version.version;
  const added = waiting?.permissions.filter((p) => p.change !== "same") ?? [];
  const busy = approve.pending || decline.pending || back.pending;
  return (
    <>
      {waiting ? (
        <Block
          title={`${next} waits for you`}
          about={
            added.length
              ? "It asks for more than the version in use. Nothing changes until you decide."
              : "Nothing changes until you decide."
          }
          end={
            <span className="fg-mline">
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void change(
                    () => decline.run({ app: app.id }),
                    `${app.name} stays on ${app.version}`,
                  )
                }
              >
                Decline
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void change(() => approve.run({ app: app.id }), `${app.name} is now ${next}`)
                }
              >
                Approve
              </Button>
            </span>
          }
        >
          <Permissions list={added} />
        </Block>
      ) : null}
      {live ? (
        <Block title="In use">
          <Row
            title={live.version}
            text={live.live_since ? `Since ${dayIn(live.live_since)}` : null}
            end={
              <Badge variant="plain" dot tone="success">
                Live
              </Badge>
            }
          />
          <Row
            title="Made by"
            text={live.trust_note}
            end={
              <>
                {live.trust_level ? <LevelBadge level={live.trust_level} /> : null}
                <span>{makerOf(app.app_id)}</span>
              </>
            }
          />
        </Block>
      ) : null}
      {kept.length ? (
        <Block title="Before" about="Going back keeps all the data. It takes a few seconds.">
          {kept.map((v) => (
            <Row
              key={v.digest}
              title={v.version}
              text={`Received ${dayIn(v.received_at)}`}
              end={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void change(
                      () => back.run({ app: app.id, to: v.version }),
                      `${app.name} is back to ${v.version}`,
                    )
                  }
                >
                  Go back to this one
                </Button>
              }
            />
          ))}
        </Block>
      ) : null}
      <Block title="Updates">
        <Row
          title="Installed by themselves"
          text="A version that asks for a new right always waits for an admin."
        />
      </Block>
    </>
  );
}
