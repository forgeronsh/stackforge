/// <reference lib="dom" />
/*
 * Whether this browser shows the pushes of the apps. A person adds it once for every app, at the
 * Organization's address, which sends them back with the id of the device in the fragment
 * (`#sf-device=dev_…`): each app keeps it, to know this browser among those of the person.
 */

import { useCallback, useEffect, useState } from "react";

import { withBase, withoutBase } from "./base.ts";

const PATH = "/_sf/notifications";
const KEPT = "sf-device";
const MARK = /(?:^#|&)sf-device=(dev_[0-9a-f]{32})$/;

export interface PushState {
  /**
   * `on`: this browser shows them. `off`: it was not added, or the person removed it. `none`: the
   * app runs without members (development), so there is nobody to tell. `loading` until it is known.
   */
  status: "loading" | "on" | "off" | "none";
  /** Leads to the Organization's page that adds this browser, and back to this one. */
  add: () => void;
  /** This browser shows no push any more, of any app. */
  remove: () => Promise<void>;
}

/** The device this browser is, as the address or an earlier visit says. */
function deviceHere(): string | null {
  const found = MARK.exec(location.hash)?.[1];
  try {
    if (found !== undefined) localStorage.setItem(KEPT, found);
    return found ?? localStorage.getItem(KEPT);
  } catch {
    // A browser that keeps nothing: known until the page closes.
    return found ?? null;
  } finally {
    if (found !== undefined)
      history.replaceState(history.state, "", location.pathname + location.search);
  }
}

export async function readPush(
  device: string | null,
  fetcher: typeof fetch = fetch,
): Promise<PushState["status"]> {
  try {
    const response = await fetcher(withBase(`${PATH}/devices`), { credentials: "same-origin" });
    if (!response.ok) return "none";
    const { devices } = (await response.json()) as { devices: { id: string }[] };
    return devices.some(({ id }) => id === device) ? "on" : "off";
  } catch {
    return "none";
  }
}

/** `const push = usePush()`, then a button that calls `push.add()` while `push.status` is `off`. */
export function usePush(): PushState {
  const [device, setDevice] = useState<string | null>(null);
  const [status, setStatus] = useState<PushState["status"]>("loading");
  useEffect(() => {
    let live = true;
    const here = deviceHere();
    setDevice(here);
    void readPush(here).then((found) => {
      if (live) setStatus(found);
    });
    return () => {
      live = false;
    };
  }, []);
  const add = useCallback(() => {
    const back = encodeURIComponent(withoutBase(location.pathname) + location.search);
    location.assign(withBase(`${PATH}/add-device?return=${back}`));
  }, []);
  const remove = useCallback(async () => {
    if (device === null) return;
    const response = await fetch(withBase(`${PATH}/devices/${device}/delete`), {
      method: "POST",
      headers: { "x-stackforge-request": "1" },
      credentials: "same-origin",
    });
    // Not theirs any more: it is off already.
    if (!response.ok && response.status !== 404)
      throw new Error(`This device could not be removed (${response.status}).`);
    setStatus("off");
  }, [device]);
  return { status, add, remove };
}
