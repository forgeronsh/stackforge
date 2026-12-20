/**
 * Where an Organization's servers are. Chosen once, when it is created, and kept on it.
 *
 * What the platform lets us decide (Cloudflare Durable Objects):
 * - A jurisdiction (`eu`, `fedramp`) is a guarantee: the object is created, run and stored
 *   inside it, and it is part of the object's id. Only `eu` is a region of ours.
 * - A location hint (`wnam`, `enam`, `sam`, `weur`, `eeur`, `apac`, `oc`, `afr`, `me`) is only
 *   a preference for where the object is first created: it is not guaranteed, and it is not
 *   part of the id. There is no Asian jurisdiction, so "Asia" can only be a hint (`apac`).
 * So Europe is a promise we keep, while USA and Asia would be best-effort placements: they
 * stay "Soon" until we choose how to word that promise.
 */

import type { ReactElement } from "react";

import { Badge } from "@stackforge/ui/badge";

export const REGION_IDS = ["eu", "us", "asia"] as const;
export type Region = (typeof REGION_IDS)[number];

export interface RegionInfo {
  id: Region;
  label: string;
  /** What it is, in a few words, under the label. */
  about: string;
  /** Whether an Organization can be created there now. */
  available: boolean;
  /** The Durable Object jurisdiction that keeps its data inside it: a guarantee. */
  jurisdiction?: "eu";
  /** Where its objects are first created, where no jurisdiction exists: a preference only. */
  locationHint?: "enam" | "apac";
}

export const DEFAULT_REGION: Region = "eu";

export const REGIONS: Record<Region, RegionInfo> = {
  eu: {
    id: "eu",
    label: "Europe",
    about: "Servers and data stay in the European Union.",
    available: true,
    jurisdiction: "eu",
  },
  us: {
    id: "us",
    label: "USA",
    about: "Servers in the United States.",
    available: false,
    locationHint: "enam",
  },
  asia: {
    id: "asia",
    label: "Asia",
    about: "Servers in Asia and the Pacific.",
    available: false,
    locationHint: "apac",
  },
};

/** The region named by `value`, or `null` when it names none. */
export function parseRegion(value: unknown): Region | null {
  return typeof value === "string" && (REGION_IDS as readonly string[]).includes(value)
    ? (value as Region)
    : null;
}

// Pixel flags, drawn one character per pixel. A letter is a colour of `PALETTE`; "." is empty.
const PALETTE: Record<string, string> = {
  b: "#2b4fb0",
  y: "#f5c518",
  w: "#f4f1ea",
  r: "#c8312d",
  n: "#243a73",
};

const W = 16;
const H = 12;

/** A grid of `fill`, then `put(x, y, c)` for each pixel to change. */
function grid(
  fill: string,
  draw: (put: (x: number, y: number, c: string) => void) => void,
): string[] {
  const rows = Array.from({ length: H }, () => fill.repeat(W).split(""));
  draw((x, y, c) => {
    const row = rows[y];
    if (row !== undefined && x >= 0 && x < W) row[x] = c;
  });
  return rows.map((r) => r.join(""));
}

const FLAGS: Record<Region, readonly string[]> = {
  // A blue field and the ring of twelve stars.
  eu: grid("b", (put) => {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      put(Math.round(7.5 + 4.2 * Math.cos(a)), Math.round(5.5 + 4.2 * Math.sin(a)), "y");
    }
  }),
  // Thirteen stripes in six, and the blue corner with its stars.
  us: grid("w", (put) => {
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x++) put(x, y, "r");
    for (let y = 0; y < 6; y++) for (let x = 0; x < 7; x++) put(x, y, "n");
    for (let y = 1; y < 6; y += 2) for (let x = 1; x < 7; x += 2) put(x, y, "w");
  }),
  // A white field, a red sun, a yellow band: not a country, a part of the world.
  asia: grid("w", (put) => {
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < W; x++) if ((x - 7.5) ** 2 + (y - 4.5) ** 2 <= 11) put(x, y, "r");
    for (let x = 0; x < W; x++) put(x, 11, "y");
  }),
};

/** The flag of a region as a crisp SVG, one rectangle per run of equal pixels. */
export function Flag({ region, scale = 2 }: { region: Region; scale?: number }): ReactElement {
  const rows = FLAGS[region];
  const width = Math.max(...rows.map((r) => r.length));
  const rects: ReactElement[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x] ?? ".";
      let end = x + 1;
      while (end < row.length && row[end] === c) end++;
      const fill = PALETTE[c];
      if (fill !== undefined)
        rects.push(<rect key={`${x}-${y}`} x={x} y={y} width={end - x} height={1} fill={fill} />);
      x = end;
    }
  });
  return (
    <svg
      className="fc-flag"
      viewBox={`0 0 ${width} ${rows.length}`}
      width={width * scale}
      height={rows.length * scale}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`${REGIONS[region].label} flag`}
    >
      {rects}
    </svg>
  );
}

/** Three big choices on one line: Europe, USA, Asia. Only the available ones can be picked. */
export function RegionPicker({ selected = DEFAULT_REGION }: { selected?: Region }): ReactElement {
  return (
    <fieldset className="fg-field fc-regions">
      <legend className="fg-field-label">Where are its servers?</legend>
      <div className="fc-region-row" role="radiogroup">
        {REGION_IDS.map((id) => {
          const r = REGIONS[id];
          return (
            <label key={id} className={`fc-region${r.available ? "" : " fc-region-off"}`}>
              <input
                type="radio"
                name="region"
                value={id}
                defaultChecked={r.available && id === selected}
                disabled={!r.available}
              />
              <Flag region={id} />
              <b>
                {r.label} {r.available ? null : <Badge tone="neutral">Soon</Badge>}
              </b>
              <span className="fg-faint">{r.about}</span>
            </label>
          );
        })}
      </div>
      <p className="fg-field-hint">
        Chosen once, now: its apps and data stay there. More regions are coming.
      </p>
    </fieldset>
  );
}

export const REGION_CSS =
  ".fc-regions{min-width:0;margin:0;border:0;padding:0}.fc-regions legend{padding:0;margin-bottom:6px}.fc-region-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.fc-region{position:relative;display:flex;flex-direction:column;border:1px solid var(--line-2);border-radius:var(--r3);background:var(--surface);box-shadow:var(--elev-slab);cursor:pointer;align-items:flex-start;gap:6px;padding:12px;transition:border-color var(--t1),box-shadow var(--t1),background-color var(--t1)}.fc-region:hover{background:var(--fill-1)}.fc-region input{position:absolute;opacity:0;width:1px;height:1px}.fc-region b{font-weight:500}.fc-region span.fg-faint{font-size:12px;line-height:16px}.fc-region:has(input:checked){border-color:var(--ink);box-shadow:0 0 0 1px var(--ink),0 2px 0 1px var(--edge-ink)}.fc-region:has(input:focus-visible){outline:2px solid var(--ink);outline-offset:2px}.fc-region-off{cursor:not-allowed;box-shadow:none}.fc-region-off:hover{background:var(--surface)}.fc-region-off .fc-flag{opacity:.45;filter:grayscale(.6)}.fc-flag{display:block;border:1px solid var(--line-2);image-rendering:pixelated}@media (max-width:480px){.fc-region-row{grid-template-columns:1fr}}";
