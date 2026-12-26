import type { ResultOf } from "@stackforge/sdk/pages";

import type { listInbox } from "../../queries/list-inbox.query.ts";

/** One thing that waits for the person, or did. */
export type Line = ResultOf<typeof listInbox>[number];
