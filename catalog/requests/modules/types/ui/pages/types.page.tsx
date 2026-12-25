// Request types, for an admin: who approves each one in a sentence, and whether it is open.
import { Add01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { navigate, useAction } from "@stackforge/sdk/pages";
import { ListGroup } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Switch } from "@stackforge/ui/controls";
import { Icon } from "@stackforge/ui/icon";
import { useState } from "react";

import { GROUPS } from "../../../../shared/flow/defaults.ts";
import { conditionText, WHO, type RuleValue } from "../../../../shared/flow/flow.ts";
import { Face, People, useApp, type TypeView } from "../../../../shared/ui/app.tsx";
import { TypeMark } from "../../../../shared/ui/flow-view.tsx";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { say, sayError } from "../../../../shared/ui/notices.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import { lasts } from "../../../../shared/ui/time.ts";
import type { answerTimes } from "../../../requests/index.ts";
import type { openType } from "../../actions/open-type.action.ts";
import type { getSetup } from "../../queries/get-setup.query.ts";
import { NewType } from "../new-type.tsx";

/** "Manager, then Finance over €500 with IT". */
const sentence = (rules: readonly RuleValue[]): string =>
  rules
    .map((r, i) => {
      const who = r.when
        ? `${WHO[r.who].title} ${conditionText(r.when).toLowerCase()}`
        : WHO[r.who].title;
      return i === 0 ? who : `${r.together ? " with " : ", then "}${who}`;
    })
    .join("");

function TypeRow({ type, usual }: { type: TypeView; usual: number | undefined }) {
  const open = useAction<typeof openType>("types.open");
  const show = () => navigate(`/types/${type.id}`);
  const setLive = (live: boolean) =>
    open
      .run({ id: type.id, live })
      .then(
        () =>
          say(
            live
              ? `${type.name} is open to everyone.`
              : `${type.name} is closed. Requests already sent go on.`,
          ),
        sayError,
      );
  return (
    <div
      className="fg-ap-row rq-typerow"
      role="button"
      tabIndex={0}
      onClick={show}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) show();
      }}
    >
      <TypeMark icon={type.icon} />
      <span className="fg-ap-t">{type.name}</span>
      <span className="rq-flowline">{sentence(type.rules)}</span>
      <span className="fg-ap-meta">
        <span className="rq-num rq-med">{usual ? lasts(usual) : ""}</span>
        {type.ownerId ? <Face id={type.ownerId} title /> : null}
        <span onClick={(e) => e.stopPropagation()}>
          <Switch
            label={<span className="fg-sr">{type.name} is open to everyone</span>}
            checked={type.live}
            disabled={open.pending}
            onChange={(e) => void setLive(e.currentTarget.checked)}
          />
        </span>
      </span>
    </div>
  );
}

function List() {
  const { types, me } = useApp();
  const setup = useKept<typeof getSetup>("types.setup", {}).data;
  const times = useKept<typeof answerTimes>("requests.answerTimes", {}).data;
  if (!me) return <Waiting error={undefined} />;
  return (
    <People of={setup?.people ?? []}>
      <div className="fg-ap-scroll">
        {[...new Set([...GROUPS, ...types.map((t) => t.group)])].map((group) => {
          const list = types.filter((t) => t.group === group);
          return list.length === 0 ? null : (
            <ListGroup key={group} label={group} count={list.length}>
              {list.map((t) => (
                <TypeRow key={t.id} type={t} usual={times?.[t.id]} />
              ))}
            </ListGroup>
          );
        })}
      </div>
    </People>
  );
}

function Types() {
  const [adding, setAdding] = useState(false);
  return (
    <Frame
      place="types"
      title={<b>Request types</b>}
      actions={
        <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
          <Icon icon={Add01Icon} size={12} variant="mono" />
          New type
        </Button>
      }
    >
      <List />
      {adding ? <NewType close={() => setAdding(false)} /> : null}
    </Frame>
  );
}

export const typesPage = page(
  { name: "types", path: "/types", title: "Request types", access: "admin" },
  Types,
);
