import { PlusIcon } from "@forgeron/icons";
import type { CSSProperties } from "react";
import { cx } from "../cx";
import { Grain } from "../grain";
import { Icon } from "../icon";
import { Skeleton } from "../skeleton";
import { AppMark, WaitingCount, type WorkspaceApp } from "./workspace";

/** The colour of a tile's grain. */
export type AppTone = "grey" | "orange" | "green" | "blue" | "pink";

export interface AppTilesApp extends WorkspaceApp {
  tone?: AppTone;
}

export interface AppTilesProps {
  /** At most eleven are drawn; the others are behind the last tile. */
  apps: ReadonlyArray<AppTilesApp>;
  /** The page of every app: the last tile. */
  allHref?: string;
  /** Six grey tiles while the apps come. */
  loading?: boolean;
  className?: string;
}

/** The most tiles of apps, the last one aside: two rows of six. */
const MOST = 11;

/** How many tiles on a row, so that no row is left with one or two: 6, then 4+4, 5+5, 6+6. */
export function tileColumns(tiles: number): number {
  if (tiles <= 6) return Math.max(1, tiles);
  return tiles <= 8 ? 4 : tiles <= 10 ? 5 : 6;
}

const columns = (tiles: number) => ({ "--n": tileColumns(tiles) }) as CSSProperties;

/** The tiles of the apps: one row up to six, three on a row on a phone. */
export function AppTiles(props: AppTilesProps) {
  const className = cx("fg-apptiles", props.className);
  if (props.loading) {
    return (
      <div className={className} style={columns(6)} aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className="fg-apptile">
            <Skeleton height={80} className="fg-apptile-sk" />
            <Skeleton width={64} height={12} />
          </span>
        ))}
      </div>
    );
  }
  const apps = props.apps.slice(0, MOST);
  // Fewer than three tiles keep the width they have among three.
  const count = Math.max(3, apps.length + (props.allHref ? 1 : 0));
  return (
    <nav className={className} style={columns(count)} aria-label="Your apps">
      {apps.map((app, i) => (
        <a key={app.id} href={app.url} className="fg-apptile" title={app.summary ?? app.name}>
          <span className={cx("fg-apptile-view", `fg-tone-${app.tone ?? "grey"}`)}>
            <Grain seed={i + 1} />
            <AppMark app={app} size={48} />
            <WaitingCount value={app.waiting} />
          </span>
          <b>{app.name}</b>
        </a>
      ))}
      {props.allHref ? (
        <a href={props.allHref} className="fg-apptile fg-apptile-all">
          <span className="fg-apptile-view">
            <Icon icon={PlusIcon} size={24} variant="mono" />
          </span>
          <b>All apps</b>
        </a>
      ) : null}
    </nav>
  );
}
