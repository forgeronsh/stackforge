// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    greetings: typeof import("./modules/greetings/data/tables/greetings.table.ts").greetings;
  }
}
