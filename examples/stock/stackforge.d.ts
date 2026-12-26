// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    reservations: typeof import("./modules/stock/data/tables/reservations.table.ts").reservations;
  }
}
