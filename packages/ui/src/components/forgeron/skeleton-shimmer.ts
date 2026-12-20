const N = 128;
const FRAMES = 60;
const STEP = 100;
const TAU = Math.PI * 2;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const live = new Set<HTMLElement>();
const frames: string[] = [];
let started = false;
let tick = 0;

function build(f: number, sc: CanvasRenderingContext2D, bc: CanvasRenderingContext2D): string {
  const t = f / FRAMES;
  const img = sc.createImageData(N, N);
  const d = img.data;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let p =
        (x + y) / N -
        t +
        0.11 * Math.sin(TAU * ((x - y) / N + t)) +
        0.05 * Math.sin(TAU * ((2 * y) / N - t));
      p -= Math.floor(p);
      let v = 1 - Math.abs(p - 0.5) / 0.26; // a bump centred on the crest
      v = v > 0 ? v * v * (3 - 2 * v) * 0.62 : 0; // eased, and never a solid fill
      const threshold = ((BAYER[(y & 3) * 4 + (x & 3)] ?? 0) + 0.5) / 16;
      d[(y * N + x) * 4 + 3] = v > threshold ? 255 : 0;
    }
  }
  sc.putImageData(img, 0, 0);
  bc.clearRect(0, 0, N * 4, N * 4);
  bc.drawImage(sc.canvas, 0, 0, N * 4, N * 4);
  return `url(${bc.canvas.toDataURL("image/png")})`;
}

function place(el: HTMLElement) {
  const box = el.closest<HTMLElement>('[data-slot="skeleton-group"]') ?? document.body;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  el.style.setProperty("--sx", `${Math.round(b.left - r.left)}px`);
  el.style.setProperty("--sy", `${Math.round(b.top - r.top)}px`);
}

function paint() {
  if (document.hidden || frames.length === 0 || live.size === 0) return;
  document.documentElement.style.setProperty("--skimg", frames[tick % frames.length] ?? "none");
  for (const el of live) place(el);
  tick++;
}

function start() {
  if (started) return;
  started = true;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const small = document.createElement("canvas");
  const big = document.createElement("canvas");
  small.width = small.height = N;
  big.width = big.height = N * 4;
  let sc: CanvasRenderingContext2D | null = null;
  let bc: CanvasRenderingContext2D | null = null;
  try {
    sc = small.getContext("2d");
    bc = big.getContext("2d");
  } catch {
    return;
  }
  if (!sc || !bc) return;
  bc.imageSmoothingEnabled = false;
  const s = sc;
  const b = bc;
  // A few frames at a time so the page stays responsive, then the loop starts.
  const gen = () => {
    const stop = Math.min(FRAMES, frames.length + 4);
    try {
      while (frames.length < stop) frames.push(build(frames.length, s, b));
    } catch {
      return;
    }
    if (frames.length < FRAMES) {
      if (frames.length === 4) paint();
      setTimeout(gen, 0);
    } else {
      tick = 0;
      setInterval(paint, STEP);
    }
  };
  setTimeout(gen, 60);
}

/** Registers a skeleton with the shared wave; returns the function that lets it go. */
export function joinShimmer(el: HTMLElement): () => void {
  live.add(el);
  start();
  if (frames.length) place(el);
  return () => {
    live.delete(el);
  };
}
