// New request: find a type, or write a sentence that starts the right form.
import { ArrowRight01Icon } from "@forgeron/icons";
import { page } from "@stackforge/sdk";
import { Link, navigate } from "@stackforge/sdk/pages";
import { Icon } from "@stackforge/ui/icon";
import { SearchBox } from "@stackforge/ui/identity";
import { useState } from "react";

import { GROUPS } from "../../../../shared/flow/defaults.ts";
import { readSentence, score } from "../../../../shared/flow/sentence.ts";
import { useApp, type TypeView } from "../../../../shared/ui/app.tsx";
import { TypeMark } from "../../../../shared/ui/flow-view.tsx";
import { Frame } from "../../../../shared/ui/frame.tsx";
import { today } from "../../../../shared/ui/time.ts";
import { startWith } from "../start.ts";

const TypeRow = ({ type }: { type: TypeView }) => (
  <Link to={`/new/${type.id}`} className="rq-type">
    <TypeMark icon={type.icon} />
    <span>
      <b>{type.name}</b>
      <small>{type.line}</small>
    </span>
  </Link>
);

function search(types: readonly TypeView[], text: string): TypeView[] {
  const said = text.trim().toLowerCase();
  const rank = (t: TypeView) =>
    `${t.name} ${t.line}`.toLowerCase().includes(said) ? 100 : score(t, said);
  return types.filter((t) => rank(t) > 0).sort((a, b) => rank(b) - rank(a));
}

function Catalog() {
  const types = useApp().types.filter((t) => t.live);
  const [text, setText] = useState("");
  const typed = text.trim() !== "";
  const found = typed ? search(types, text) : types;
  const guess = readSentence(text, types, today());
  const other = types.find((t) => t.id === "other");
  const start = () => {
    startWith(guess);
    if (guess) navigate(`/new/${guess.type}`);
  };
  const groups = [...new Set([...GROUPS, ...types.map((t) => t.group)])];
  return (
    <div className="rq-scroll">
      <div className="rq-catalog">
        <h1>What do you need?</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (guess) start();
            else if (typed && found[0]) navigate(`/new/${found[0].id}`);
          }}
        >
          <SearchBox
            autoFocus
            aria-label="Find a request, or describe it"
            placeholder="Find a request, or describe it: 3 days off next week"
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
          />
        </form>
        {guess ? (
          <button type="button" className="rq-guess" onClick={start}>
            <Icon icon={ArrowRight01Icon} size={12} variant="mono" />
            <span>
              <b>Start from this sentence</b>
              <small>{guess.said}. You check it before it goes.</small>
            </span>
          </button>
        ) : null}
        {typed ? (
          <div className="rq-types">
            {found.map((t) => (
              <TypeRow key={t.id} type={t} />
            ))}
            {found.length === 0 && other ? <TypeRow type={other} /> : null}
          </div>
        ) : (
          groups.map((group) => {
            const list = types.filter((t) => t.group === group);
            return list.length === 0 ? null : (
              <section key={group}>
                <h2 className="rq-h">{group}</h2>
                <div className="rq-types">
                  {list.map((t) => (
                    <TypeRow key={t.id} type={t} />
                  ))}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

const NewPage = () => (
  <Frame place="mine" title={<b>New request</b>}>
    <Catalog />
  </Frame>
);

export const catalogPage = page(
  { name: "new", path: "/new", title: "New request", access: "write" },
  NewPage,
);
