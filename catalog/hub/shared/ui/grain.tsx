// The grain of the Forgeron landing, on the home page: the two top corners of the page, and two
// opposite corners of each app's tile. Its two tones are the CSS custom properties `--grain-1`
// and `--grain-2`, so a tile takes its app's colour from the stylesheet. It stands still for a
// reader who asked for less motion, and stops off screen.
import { bayer } from "@forgeron/shaders";
import { animateCanvas, prefersStill } from "@forgeron/shaders/dom";
import { useEffect, useRef } from "react";

type Level = (x: number, y: number, t: number, w: number, h: number) => number;

/** The side of one grain, in CSS pixels. */
const PX = 4;

const swirl = (x: number, y: number, t: number) =>
  0.5 + 0.5 * Math.sin(x / 74 + t * 0.9 + Math.sin(y / 58 - t * 0.6) * 1.8);

/** The top corners of the page; the words in the middle stay clean. */
const corners: Level = (x, y, t, w, h) => {
  const side = Math.min(x, w - x);
  const c = Math.max(0, 1 - Math.hypot(side / Math.min(w * 0.25, 420), y / (h * 0.98)));
  return (
    c * (0.5 + 0.45 * swirl(x, y, t) + 0.25 * (0.5 + 0.5 * Math.sin((x + y * 1.7) / 190 - t * 0.5)))
  );
};

/** Two opposite corners of a tile; `seed` turns it, so two tiles never move alike. */
const tile =
  (seed: number): Level =>
  (x, y, t, w, h) => {
    const u = seed % 2 ? w - x : x;
    const a = Math.max(0, 1 - Math.hypot(u / (w * 0.62), y / (h * 0.8)));
    const b = Math.max(0, 1 - Math.hypot((w - u) / (w * 0.5), (h - y) / (h * 0.7)));
    return Math.max(a, b * 0.8) * (0.62 + 0.5 * swirl(x + seed * 97, y + seed * 41, t));
  };

/** A custom property as red, green, blue: the browser resolves `light-dark()` on `color`. */
function toneOf(canvas: HTMLCanvasElement, name: string): number[] {
  canvas.style.color = `var(${name})`;
  return (getComputedStyle(canvas).color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
}

export function Grain({ seed, className }: { seed?: number; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const level = seed === undefined ? corners : tile(seed);
    let image: ImageData;
    let tones: ReadonlyArray<readonly number[]> = [];
    const paint = () => {
      tones = ["--grain-1", "--grain-2"].map((name) => toneOf(canvas, name));
    };
    const handle = animateCanvas(canvas, {
      fps: 12,
      still: prefersStill(canvas),
      resize() {
        canvas.width = Math.max(1, Math.round(canvas.clientWidth / PX));
        canvas.height = Math.max(1, Math.round(canvas.clientHeight / PX));
        image = context.createImageData(canvas.width, canvas.height);
        paint();
      },
      draw(t) {
        const { width, height, data } = image;
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const v = level(x * PX, y * PX, t, width * PX, height * PX);
            const b = bayer(x, y, 8);
            const tone = v > 0.5 + b ? tones[1] : v > 0.04 + b * 0.9 ? tones[0] : undefined;
            const o = (y * width + x) * 4;
            data[o] = tone?.[0] ?? 0;
            data[o + 1] = tone?.[1] ?? 0;
            data[o + 2] = tone?.[2] ?? 0;
            data[o + 3] = tone ? 255 : 0;
          }
        context.putImageData(image, 0, 0);
      },
    });
    const theme = new MutationObserver(paint);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      theme.disconnect();
      handle.destroy();
    };
  }, [seed]);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
