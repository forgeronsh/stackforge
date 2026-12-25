// Trust: which apps may be installed here, and who vouches for the ones that are.
import { page } from "@stackforge/sdk";
import { navigate, useAction, useQuery } from "@stackforge/sdk/pages";
import { RadioGroup, Switch } from "@stackforge/ui/controls";

import { byMaker } from "../../../../shared/ui/org.ts";
import { Block, LevelBadge, Mark, Row, useNow } from "../../../../shared/ui/parts.tsx";
import { Administration, Page, useChange, useHere } from "../../../../shared/ui/shell.tsx";
import type { setTrustPolicy } from "../../actions/set-trust-policy.action.ts";
import type { getOverview } from "../../queries/get-overview.query.ts";
import type { getTrustPolicy } from "../../queries/get-trust-policy.query.ts";

function Trust() {
  const { org } = useHere();
  const change = useChange();
  const policy = useQuery<typeof getTrustPolicy>("apps.trust", {});
  const states = useQuery<typeof getOverview>("apps.overview", {});
  const set = useAction<typeof setTrustPolicy>("apps.setTrust");
  const known = policy.data;
  const [trusted, chooseTrusted] = useNow(known?.only_trusted ?? false);
  const [cloud, chooseCloud] = useNow(known?.official_builds_only ?? false);
  const now = { only_trusted: trusted, official_builds_only: cloud };
  const save = (next: Partial<typeof now>) =>
    change(
      () => set.run({ ...now, ...next }),
      "Trust rule changed",
      () => set.run(now),
    );
  const levelOf = (id: string) => states.data?.find((s) => s.app === id)?.trust_level;
  const outside = trusted ? org.apps.filter((a) => levelOf(a.id) === "developer") : [];
  return (
    <Page title="Trust">
      <Block title="Apps you allow" about="Applies to what is installed from now on.">
        {policy.error ? <p className="ad-hint">{policy.error.message}</p> : null}
        {known ? (
          <>
            <RadioGroup
              label={<span className="ad-sr">Apps you allow</span>}
              value={trusted ? "trusted" : "all"}
              onChange={(v: string) =>
                chooseTrusted(v === "trusted", save({ only_trusted: v === "trusted" }))
              }
              options={[
                {
                  value: "trusted",
                  label: "Official and partners",
                  hint: "Made by Forgeron, or by a company Forgeron has checked",
                },
                {
                  value: "all",
                  label: "Those, and the ones your team builds",
                  hint: "Marked Developer everywhere",
                },
              ]}
            />
            <Row
              title="Only apps built by Forgeron Cloud"
              text="Refuses an app that was built on someone's computer"
              end={
                <Switch
                  aria-label="Only apps built by Forgeron Cloud"
                  checked={cloud}
                  onCheckedChange={(on) => chooseCloud(on, save({ official_builds_only: on }))}
                />
              }
            />
            {outside.length ? (
              <p className="ad-hint">
                {outside.map((a) => a.name).join(", ")} {outside.length === 1 ? "keeps" : "keep"}{" "}
                running: the rule is for new installs.
              </p>
            ) : null}
          </>
        ) : null}
      </Block>
      <Block title="Installed apps" about="Who vouches for each one.">
        {org.apps.map((app) => {
          const level = levelOf(app.id);
          return (
            <Row
              key={app.id}
              mark={<Mark app={app} size={24} />}
              title={app.name}
              text={`By ${byMaker(app.app_id)}`}
              onClick={() => navigate(`/apps/${app.id}/versions`)}
              end={level ? <LevelBadge level={level} /> : null}
            />
          );
        })}
      </Block>
    </Page>
  );
}

export const trustPage = page(
  { name: "trust", path: "/trust", title: "Trust", access: "read" },
  () => (
    <Administration title="Trust">
      <Trust />
    </Administration>
  ),
);
