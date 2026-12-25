import { Settings01Icon, BellIcon } from "@forgeron/icons";
import type { ReactNode } from "react";
import { Button } from "../button";
import { Icon } from "../icon";
import { IconButton } from "../identity";
import { Skeleton } from "../skeleton";
import { AppMark, type WorkspaceApp } from "./workspace";
import { WorkspacePanel } from "./workspace-panel";

/** One notification, or several about the same thing folded in one. */
export interface WorkspaceNotification {
  id: string;
  /** The app that sent it. */
  app: Pick<WorkspaceApp, "name" | "icon">;
  title: string;
  body?: string | null;
  /** Where it leads. */
  href: string;
  /** When, in words: "4 min", "Tuesday". */
  when: string;
  read?: boolean;
  /** How many are folded in this row, when more than one. */
  count?: number;
}

export interface NotificationListProps {
  notifications: ReadonlyArray<WorkspaceNotification>;
  /** The person opened one: mark it read. */
  onOpen?: (notification: WorkspaceNotification) => void;
}

/** Notifications, two lines each: a square marks the unread ones. */
export function NotificationList(props: NotificationListProps) {
  return (
    <ul className="fg-ws-notes">
      {props.notifications.map((n) => (
        <li key={n.id}>
          <a
            href={n.href}
            className="fg-ws-note"
            data-read={n.read ? "" : undefined}
            onClick={() => props.onOpen?.(n)}
          >
            <AppMark app={n.app} size={24} />
            <span className="fg-ws-note-t">
              <b>{n.title}</b>
              <span>{n.body ?? n.app.name}</span>
            </span>
            <span className="fg-ws-note-w">
              {n.count && n.count > 1 ? <span className="fg-ws-note-n">{n.count}</span> : null}
              {n.when}
              {n.read ? null : <i className="fg-ws-dot" role="img" aria-label="Unread" />}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export interface NotificationBellProps {
  /** The latest ones, newest first; `undefined` while they come. The panel shows six. */
  notifications: ReadonlyArray<WorkspaceNotification> | undefined;
  /** How many are unread, in all. */
  unread: number;
  onOpen?: (notification: WorkspaceNotification) => void;
  onReadAll?: () => void;
  /** The page of all of them. */
  allHref?: string | null;
  /** The page of the person's choices. */
  settingsHref?: string | null;
  /** What went wrong, when they could not come. */
  error?: ReactNode;
  /** The panel opens above the bell: at the bottom of an app's menu. */
  up?: boolean;
}

const SHOWN = 6;

/** The bell, the number of unread ones beside it, and the panel of the latest. */
export function NotificationBell(props: NotificationBellProps) {
  const { notifications, unread } = props;
  return (
    <WorkspacePanel
      label="Notifications"
      width={400}
      side={props.up ? "top" : "bottom"}
      align={props.up ? "start" : "end"}
      trigger={
        <button
          type="button"
          className="fg-btn fg-iconbtn fg-ws-bell"
          data-n={unread > 0 ? unread : undefined}
          aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        >
          <Icon icon={BellIcon} size={12} variant="mono" />
          {unread > 0 ? <span>{unread > 99 ? "99+" : unread}</span> : null}
        </button>
      }
    >
      <div className="fg-ws-panel-h">
        <b>Notifications</b>
        <span className="fg-bar-end">
          {unread > 0 && props.onReadAll ? (
            <Button variant="ghost" size="sm" onClick={props.onReadAll}>
              Mark all read
            </Button>
          ) : null}
          {props.settingsHref ? (
            <IconButton
              size="sm"
              icon={Settings01Icon}
              label="Notification settings"
              href={props.settingsHref}
            />
          ) : null}
        </span>
      </div>
      {props.error ? (
        <p className="fg-ws-none">{props.error}</p>
      ) : notifications === undefined ? (
        <div className="fg-ws-notes" aria-busy="true">
          {[180, 220, 150].map((width) => (
            <span key={width} className="fg-ws-note">
              <Skeleton width={24} height={24} />
              <Skeleton width={width} height={12} />
            </span>
          ))}
        </div>
      ) : notifications.length === 0 ? (
        <p className="fg-ws-none">Nothing yet. What happens in your apps shows here.</p>
      ) : (
        <NotificationList
          notifications={notifications.slice(0, SHOWN)}
          {...(props.onOpen ? { onOpen: props.onOpen } : {})}
        />
      )}
      {notifications?.length && props.allHref ? (
        <Button variant="ghost" className="fg-ws-wide" href={props.allHref}>
          See all
        </Button>
      ) : null}
    </WorkspacePanel>
  );
}
