// What names the things an issue points at: teams, statuses, labels and projects. The frame of
// every page reads them once and shares them.
import { createContext } from "react";

export interface TeamInfo {
  id: string;
  key: string;
  name: string;
  memberIds: readonly string[];
  leadId: string | null;
  defaultStatusId: string;
  settings: {
    timezone: string;
    cycles: { enabled: boolean; weeks: number; startDay: number };
    estimates: { scale: string; allowZero: boolean };
    triage: { enabled: boolean };
    sla: {
      enabled: boolean;
      rules: readonly {
        priority: number;
        labelId: string | null;
        hours: number | null;
        businessDays: number | null;
      }[];
    };
    autoArchiveMonths: number;
  };
}

export interface Catalog {
  ready: boolean;
  /** The person is an admin of the app: they create teams and manage every one. */
  admin: boolean;
  teams: readonly TeamInfo[];
  statuses: readonly {
    id: string;
    teamId: string;
    name: string;
    family: string;
    color: string;
  }[];
  labels: readonly { id: string; teamId: string | null; name: string; color: string }[];
  projects: readonly { id: string; name: string; teamIds: readonly string[] }[];
}

export const EMPTY_CATALOG: Catalog = {
  ready: false,
  admin: false,
  teams: [],
  statuses: [],
  labels: [],
  projects: [],
};

export const CatalogContext = createContext<Catalog>(EMPTY_CATALOG);

/** The statuses an issue of a team can take: triage and duplicate have their own actions. */
export const statusesOf = (catalog: Catalog, teamId: string, current = "") =>
  catalog.statuses.filter(
    (s) => s.teamId === teamId && (!["triage", "duplicate"].includes(s.family) || s.id === current),
  );
