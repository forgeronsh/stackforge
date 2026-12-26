// How long each type usually takes, for the page of the types: the requests know it, and the
// types module does not depend on them.
import type { answerTimes } from "../../modules/requests/index.ts";
import { useKept } from "./kept.ts";

/** Hours by type; undefined until it is read. */
export const useUsualTimes = () => useKept<typeof answerTimes>("requests.answerTimes", {}).data;
