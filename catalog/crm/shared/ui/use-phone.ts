import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 760px)";
const subscribe = (tell: () => void) => {
  const media = matchMedia(QUERY);
  media.addEventListener("change", tell);
  return () => media.removeEventListener("change", tell);
};

/** Whether the page is as narrow as a phone: lists open pages rather than a panel. */
export const usePhone = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => matchMedia(QUERY).matches,
    () => false,
  );
