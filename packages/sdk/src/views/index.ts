/// <reference lib="dom" />
/*
 * `@stackforge/sdk/views`: what runs inside a view, the card or panel an assistant shows. The
 * build bundles each view (`modules/<module>/ui/views/*.view.tsx`) with a generated entry that
 * calls {@link mountView}, and seals it into one HTML file. Same components, same queries and
 * actions as a page ({@link useQuery}, {@link useAction}), over the host instead of `fetch`.
 */

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

import type { ViewDefinition } from "../declarations.ts";
import { createHooks } from "../hooks.ts";
import { Bridge, callOperation, connect, type HostContext, type ViewInit } from "./bridge.ts";

export { ApiError, type InputOf, type ResultOf, type Wire } from "../pages/client.ts";
export type { ActionState, QueryState } from "../hooks.ts";
export type { HostContext, ViewInit } from "./bridge.ts";

/** What a view component receives. */
export interface ViewProps<P = Record<string, unknown>> {
  /** What the assistant passed (`forgeron_show` or `forgeron_open`), checked by `params` when declared. */
  params: P;
}

/** What a view asks of the conversation around it. */
export interface Host {
  context: HostContext;
  /** Writes a message in the conversation as the person, for the assistant to answer. */
  sendMessage(text: string): Promise<void>;
  /** Opens an address in the person's browser, the host asking first. */
  openLink(url: string): Promise<void>;
  /** Asks to be shown larger, or back inline; the host may refuse. Gives the mode now in force. */
  requestDisplayMode(mode: "inline" | "fullscreen"): Promise<string>;
}

interface Current {
  bridge: Bridge;
  init: ViewInit;
  host: Host;
}

const CurrentContext = createContext<Current | null>(null);

let active: Current | null = null;

const hooks = createHooks({
  query: (name, input, init) => callOperation(need().bridge, need().init, name, input, init.signal),
  action: (name, input) => callOperation(need().bridge, need().init, name, input),
});

function need(): Current {
  if (active === null) throw new Error("A view runs only inside the host's frame.");
  return active;
}

/** Runs a query as the person; reads again after any action of the view succeeded. */
export const useQuery = hooks.useQuery;
/** An action to run from a view. */
export const useAction = hooks.useAction;

/** The conversation around the view. */
export function useHost(): Host {
  const current = useContext(CurrentContext);
  if (current === null) throw new Error("useHost needs a view.");
  return current.host;
}

function hostOf(bridge: Bridge, init: ViewInit): Host {
  return {
    context: init.hostContext ?? {},
    async sendMessage(text) {
      await bridge.request("ui/message", { role: "user", content: [{ type: "text", text }] });
    },
    async openLink(url) {
      await bridge.request("ui/open-link", { url });
    },
    async requestDisplayMode(mode) {
      const result = (await bridge.request("ui/request-display-mode", { mode })) as {
        mode?: string;
      };
      return result.mode ?? mode;
    },
  };
}

/** Tells the host how tall the view is, so a card takes the room it needs and no more. */
function useReportSize(bridge: Bridge): void {
  useEffect(() => {
    const send = () =>
      bridge.notify("ui/notifications/size-changed", {
        width: Math.ceil(document.documentElement.scrollWidth),
        height: Math.ceil(document.documentElement.scrollHeight),
      });
    const observer = new ResizeObserver(send);
    observer.observe(document.documentElement);
    send();
    return () => observer.disconnect();
  }, [bridge]);
}

function Frame(props: { view: ViewDefinition; bridge: Bridge; init: ViewInit }): ReactNode {
  const [context, setContext] = useState<HostContext>(props.init.hostContext ?? {});
  useEffect(
    () =>
      props.bridge.onMessage((method, params) => {
        if (method === "ui/notifications/host-context-changed")
          setContext((c) => ({ ...c, ...params }));
      }),
    [props.bridge],
  );
  const current = useMemo<Current>(() => {
    const init = { ...props.init, hostContext: context };
    const next = { bridge: props.bridge, init, host: hostOf(props.bridge, init) };
    active = next;
    return next;
  }, [props.bridge, props.init, context]);
  useReportSize(props.bridge);
  useEffect(() => {
    if (context.theme) document.documentElement.dataset["theme"] = context.theme;
  }, [context.theme]);
  const schema = props.view.options.params;
  const parsed = schema ? schema.safeParse(props.init.params) : undefined;
  const params = parsed ? (parsed.success ? parsed.data : undefined) : props.init.params;
  return createElement(
    CurrentContext.Provider,
    { value: current },
    params === undefined
      ? createElement("p", { role: "alert" }, "This view was opened with parameters it cannot use.")
      : createElement(props.view.component as ComponentType<ViewProps<unknown>>, { params }),
  );
}

/**
 * Draws the view in the host's frame: the handshake (or the loader's), then the component. Run
 * by the entry the build generates for each view.
 */
export function mountView(view: ViewDefinition): void {
  const root = document.getElementById("sf-view") ?? document.body;
  const bridge = new Bridge();
  void connect(bridge).then((init) => {
    active = { bridge, init, host: hostOf(bridge, init) };
    createRoot(root).render(createElement(Frame, { view, bridge, init }));
  });
}
