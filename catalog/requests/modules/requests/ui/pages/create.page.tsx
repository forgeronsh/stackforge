// The form of a request: a few questions and, beside them, who will approve, drawn again as the
// answers change. Also where a draft goes on, and where a request sent back is changed.
import { Cancel01Icon, Delete02Icon, Tick02Icon } from "@forgeron/icons";
import { page, z } from "@stackforge/sdk";
import {
  navigate,
  uploadFile,
  useAction,
  useLocation,
  type PageProps,
  type ResultOf,
} from "@stackforge/sdk/pages";
import { EmptyView } from "@stackforge/ui/blocks/app-view";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { useMemo, useState } from "react";

import { flowOf } from "../../../../shared/flow/flow.ts";
import { factsOf, missing } from "../../../../shared/flow/form.ts";
import { People, useApp, type TypeView } from "../../../../shared/ui/app.tsx";
import { Flow } from "../../../../shared/ui/flow-view.tsx";
import { FormFields } from "../../../../shared/ui/form-fields.tsx";
import { Crumbs, Frame } from "../../../../shared/ui/frame.tsx";
import { useKept } from "../../../../shared/ui/kept.ts";
import { say, sayError } from "../../../../shared/ui/notices.ts";
import { Waiting } from "../../../../shared/ui/waiting.tsx";
import { lasts } from "../../../../shared/ui/time.ts";
import type { findApprovers } from "../../../types/index.ts";
import type { joinFile } from "../../actions/join-file.action.ts";
import type { removeDraft } from "../../actions/remove-draft.action.ts";
import type { saveDraft } from "../../actions/save-draft.action.ts";
import type { sendRequest } from "../../actions/send-request.action.ts";
import type { answerTimes } from "../../queries/answer-times.query.ts";
import { useRequest } from "../request-view.tsx";
import { takeStart } from "../start.ts";
import type { Listed } from "../walk.tsx";

type Upload = Parameters<typeof uploadFile>[0];

/** Sends the files chosen here; gives how the request names them. */
function useJoin() {
  const { run } = useAction<typeof joinFile>("requests.joinFile");
  return (files: readonly File[]) =>
    Promise.all(
      files.map(async (file) => {
        const { name, size, type } = file;
        const { key, upload } = (await run({ name, size, type })) as ResultOf<typeof joinFile>;
        await uploadFile(upload as Upload, file);
        return { key, name, size };
      }),
    );
}

function Form({ type, from }: { type: TypeView; from?: Listed | undefined }) {
  // A request sent back keeps its own questions; anything else takes those of today.
  const kept = from?.status === "sent-back" ? from : undefined;
  const { fields, rules, after } = kept ?? type;
  const [values, setValues] = useState<Record<string, string>>(
    () => from?.values ?? takeStart(type.id),
  );
  const [joined, setJoined] = useState(from?.files ?? []);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const join = useJoin();
  const send = useAction<typeof sendRequest>("requests.send");
  const draft = useAction<typeof saveDraft>("requests.saveDraft");
  const remove = useAction<typeof removeDraft>("requests.removeDraft");
  const { ready } = useApp();
  const asked = useKept<typeof findApprovers>("types.approvers", { type: type.id }).data;
  const times = useKept<typeof answerTimes>("requests.answerTimes", {}).data;

  const { amount, days } = factsOf(fields, values);
  const steps = useMemo(
    () => (asked ? flowOf(rules, after, { amount, days }, asked.approvers) : []),
    [asked, rules, after, amount, days],
  );
  const gaps = missing(fields, values);
  const filled = Object.values(values).some(Boolean) || files.length > 0;
  const usual = times?.[type.id];

  const submit = async (how: "send" | "draft") => {
    setSending(true);
    try {
      const all = [...joined, ...(await join(files))];
      setJoined(all);
      setFiles([]);
      const input = { ...(from ? { id: from.id } : {}), type: type.id, values, files: all };
      if (how === "draft") {
        await draft.run(input);
        say("Kept as a draft.");
        navigate("/mine");
      } else {
        const { id } = await send.run(input);
        say("Sent. You are told at each step.");
        navigate(`/r/${id}`);
      }
    } catch (error) {
      sayError(error);
      setSending(false);
    }
  };

  return (
    <div className="rq-box">
      <div className="rq-req">
        <div className="rq-main">
          <form
            className="rq-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (gaps.length === 0 && !sending) void submit("send");
            }}
          >
            <header className="rq-top">
              <div className="rq-title">
                <h2>{type.name}</h2>
              </div>
              {type.line ? <span className="fg-muted">{type.line}</span> : null}
            </header>
            <FormFields
              fields={fields}
              values={values}
              change={(more) => setValues((v) => ({ ...v, ...more }))}
              files={files}
              setFiles={setFiles}
              joined={
                joined.length > 0 ? (
                  <span className="rq-files">
                    {joined.map((f) => (
                      <Button
                        key={f.key}
                        type="button"
                        size="sm"
                        aria-label={`Remove ${f.name}`}
                        onClick={() => setJoined(joined.filter((x) => x !== f))}
                      >
                        {f.name}
                        <Icon icon={Cancel01Icon} size={12} variant="mono" />
                      </Button>
                    ))}
                  </span>
                ) : null
              }
            />
            {days !== null && days > 0 ? (
              <p className="rq-result">
                <Icon icon={Tick02Icon} size={12} variant="mono" />
                <b>
                  {days} working {days === 1 ? "day" : "days"}
                </b>
              </p>
            ) : null}
            <div className="rq-send">
              <Button
                variant="primary"
                type="submit"
                disabled={gaps.length > 0 || sending || !ready}
              >
                {sending && send.pending ? "Sending" : "Send"}
              </Button>
              {filled && !kept ? (
                <Button
                  variant="ghost"
                  type="button"
                  disabled={sending}
                  onClick={() => void submit("draft")}
                >
                  Keep as a draft
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => navigate(from ? "/mine" : "/new")}
                >
                  Cancel
                </Button>
              )}
              {gaps.length > 0 ? (
                <span className="fg-faint">
                  {gaps.length === 1
                    ? `Missing: ${gaps[0]!.label.toLowerCase()}`
                    : `${gaps.length} answers missing`}
                </span>
              ) : null}
              {from?.status === "draft" ? (
                <IconButton
                  icon={Delete02Icon}
                  label="Delete the draft"
                  onClick={() =>
                    void remove.run({ id: from.id }).then(() => {
                      say("Draft deleted.");
                      navigate("/mine");
                    }, sayError)
                  }
                />
              ) : null}
            </div>
          </form>
        </div>
        <aside className="rq-side" aria-label="Who approves">
          <h3>Who approves</h3>
          {ready ? (
            <People of={asked?.people ?? []}>
              <Flow steps={steps} after={after} />
            </People>
          ) : (
            <p className="rq-sub">
              Nobody can answer yet. An admin says who approves in the settings of Requests.
            </p>
          )}
          {usual ? <p className="rq-sub rq-usual">Usually answered in {lasts(usual)}.</p> : null}
        </aside>
      </div>
    </div>
  );
}

/** The form of a draft, or of a request sent back, once it was read. */
function Again({ type, id }: { type: TypeView; id: string }) {
  const { data, error } = useRequest(id);
  if (!data) return <Waiting error={error} />;
  return <Form type={type} from={data.request} />;
}

function Body({ id }: { id: string }) {
  const { types, me } = useApp();
  const from = useLocation().search.get("from");
  const type = types.find((t) => t.id === id);
  if (!me) return <Waiting error={undefined} />;
  if (!type)
    return (
      <EmptyView
        scene="lost"
        title="This request type is closed"
        text="It may have another name now."
        action={<Button onClick={() => navigate("/new")}>See all the types</Button>}
      />
    );
  return from ? <Again key={from} type={type} id={from} /> : <Form key={id} type={type} />;
}

const Name = ({ id }: { id: string }) => useApp().types.find((t) => t.id === id)?.name ?? "";

const CreatePage = ({ params: { type } }: PageProps<{ type: string }>) => (
  <Frame
    place="mine"
    title={
      <Crumbs to="/new" parent="New request">
        <Name id={type} />
      </Crumbs>
    }
  >
    <Body id={type} />
  </Frame>
);

export const createPage = page(
  {
    name: "create",
    path: "/new/:type",
    title: "New request",
    access: "write",
    params: z.object({ type: z.string() }),
  },
  CreatePage,
);
