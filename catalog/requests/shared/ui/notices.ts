// Short messages for the person. They live outside the pages: "Sent" is said on the page that
// opens next, and a refusal is said wherever the person is by then.
export interface Notice {
  title: string;
  bad?: boolean;
}

let waiting: Notice[] = [];
let listener: ((notice: Notice) => void) | null = null;

function push(notice: Notice): void {
  if (listener) listener(notice);
  else waiting.push(notice);
}

export const say = (title: string): void => push({ title });
export const sayError = (error: unknown): void =>
  push({ title: error instanceof Error ? error.message : "It did not work.", bad: true });

/** The frame on screen shows them; those said while none was come first. */
export function onNotice(show: (notice: Notice) => void): () => void {
  listener = show;
  const late = waiting;
  waiting = [];
  for (const notice of late) show(notice);
  return () => {
    if (listener === show) listener = null;
  };
}
