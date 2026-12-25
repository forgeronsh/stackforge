// What names the things an issue points at: teams, statuses, labels and projects. The frame of
// every page reads them once and shares them.
import { createContext } from "react";

interface TeamInfo {
  id: string;
  key: string;
  name: string;
  memberIds: readonly string[];
  settings: {
    cycles: { enabled: boolean };
    estimates: { scale: string; allowZero: boolean };
    triage: { enabled: boolean };
  };
}

export interface Catalog {
  ready: boolean;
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
  teams: [],
  statuses: [],
  labels: [],
  projects: [],
};

export const CatalogContext = createContext<Catalog>(EMPTY_CATALOG);
