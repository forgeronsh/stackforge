import { useEffect, useRef, type CanvasHTMLAttributes } from "react";
import { BLUEPRINT_SCENES } from "./blueprint-scenes";
import { cx } from "./cx";

export type BlueprintScene = keyof typeof BLUEPRINT_SCENES;

export interface BlueprintProps extends Omit<
  CanvasHTMLAttributes<HTMLCanvasElement>,
  "className" | "children" | "width" | "height"
> {
  /** `tray` (an inbox), `search` (no result), `lost` (not found), `drop` (an upload), `done`, `parts`. */
  scene: BlueprintScene;
  /** Screen pixels per cell: 2 (default) or 1 in a tight place. */
  scale?: 1 | 1.5 | 2;
  className?: string;
}

const decoded = new Map<BlueprintScene, Uint8Array>();

/** The cells of a scene, one colour slot per cell. */
export function blueprintCells(scene: BlueprintScene): Uint8Array {
  const hit = decoded.get(scene);
  if (hit) return hit;
  const { w, h, d } = BLUEPRINT_SCENES[scene];
  const bin = atob(d);
  const out = new Uint8Array(w * h);
  let p = 0;
  for (let i = 0; i + 1 < bin.length; i += 2) {
    const count = bin.charCodeAt(i + 1);
    out.fill(bin.charCodeAt(i), p, p + count);
    p += count;
  }
  decoded.set(scene, out);
  return out;
}

function paint(canvas: HTMLCanvasElement, scene: BlueprintScene) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { w, h } = BLUEPRINT_SCENES[scene];
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const pctx = probe.getContext("2d", { willReadFrequently: true });
  const rgb = (css: string): number => {
    if (!pctx) return 0;
    pctx.clearRect(0, 0, 1, 1);
    pctx.fillStyle = "#000";
    pctx.fillStyle = css.trim() || "#000";
    pctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = pctx.getImageData(0, 0, 1, 1).data;
    return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  };
  const cs = getComputedStyle(canvas);
  const ink = rgb(cs.getPropertyValue("--ink"));
  const palette = [
    0,
    0,
    ink,
    rgb(cs.getPropertyValue("--ink-3")),
    rgb(cs.getPropertyValue("--edge")),
    ink,
    ink,
    rgb(cs.getPropertyValue("--bad")),
  ];
  const cells = blueprintCells(scene);
  const img = ctx.createImageData(w, h);
  const buf = new Uint32Array(img.data.buffer);
  for (let i = 0; i < cells.length; i++) buf[i] = palette[cells[i]!] ?? 0;
  ctx.putImageData(img, 0, 0);
}

/** An isometric blueprint scene in pixels, painted with the theme's ink; it repaints when the theme changes. */
export function Blueprint({ scene, scale = 2, className, style, ...rest }: BlueprintProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { w, h } = BLUEPRINT_SCENES[scene];
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => paint(canvas, scene);
    draw();
    const observer = new MutationObserver(draw);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", draw);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", draw);
    };
  }, [scene]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-slot="blueprint"
      {...rest}
      width={w}
      height={h}
      className={cx("fg-blueprint", className)}
      style={{ width: w * scale, height: h * scale, ...style }}
    />
  );
}
