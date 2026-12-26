// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    orders: typeof import("./modules/orders/data/tables/orders.table.ts").orders;
  }
}
