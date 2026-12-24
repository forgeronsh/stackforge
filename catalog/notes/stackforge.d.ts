// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    notes: typeof import("./modules/notes/data/tables/notes.table.ts").notes;
  }
}
