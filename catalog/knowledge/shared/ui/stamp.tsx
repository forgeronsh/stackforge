// The drawing a space wears, from the Forgeron Stamps.
import stamps from "./stamps.json";

const DRAWN = stamps as unknown as Record<string, [fill: string, d: string][]>;
export const STAMPS = Object.keys(DRAWN);

export function Stamp({ id, size }: { id: string; size: number }) {
  return (
    <svg className="k-stamp" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {(DRAWN[id] ?? DRAWN["knowledge"]!).map(([fill, d]) => (
        <path key={fill + d.slice(0, 12)} fill={fill} d={d} />
      ))}
    </svg>
  );
}
