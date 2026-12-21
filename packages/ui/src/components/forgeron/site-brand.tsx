import type { ComponentProps } from "react";
import { cx } from "./cx";
import { Logo } from "./logo";
import { PixelText } from "./pixel-text";

/* The slash of the banner: a staircase two cells wide on a 14-cell column, one row per cell. */
const SLASH_ROWS = Array.from({ length: 14 }, (_, y) => Math.floor((13 - y) / 2));

export interface SiteBrandProps extends Omit<ComponentProps<"a">, "children"> {
  /** The site's name, as it reads after the slash: "icons", "ui", "font", "blueprints". */
  site: string;
  /** Height of the anvil in px. */
  size?: number;
  /** Write the name as given ("blueprints") instead of in capitals. */
  keepCase?: boolean;
}

/**
 * The header lockup of every Forgeron site: the anvil alone (never the word), a slash, the site's name in the
 * pixel face ("[anvil] / icons"). One component, so no site draws it its own way.
 */
export function SiteBrand({
  site,
  size = 21,
  href = "/",
  keepCase,
  className,
  style,
  ...rest
}: SiteBrandProps) {
  return (
    <a
      data-slot="site-brand"
      className={cx("fg-site-brand", className)}
      href={href}
      aria-label={`Forgeron ${site}, home`}
      style={{ gap: (size * 6) / 14, ...style }}
      {...rest}
    >
      <Logo variant="symbol" size={size} aria-hidden="true" role="presentation" />
      <svg
        className="fg-site-brand-sep"
        width={(size * 8) / 14}
        height={size}
        viewBox="0 0 8 14"
        shapeRendering="crispEdges"
        aria-hidden="true"
      >
        {SLASH_ROWS.map((x, y) => (
          <rect key={y} x={x} y={y} width="2" height="1" fill="currentColor" />
        ))}
      </svg>
      <PixelText
        text={site}
        bold
        keepCase={keepCase}
        className="fg-site-brand-name"
        style={{ height: Math.max(7, Math.round(size / 7) * 7) * (keepCase ? 11 / 7 : 1) }}
      />
    </a>
  );
}
