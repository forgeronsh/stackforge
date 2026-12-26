// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    comments: typeof import("./modules/comments/data/tables/comments.table.ts").comments;
    favorites: typeof import("./modules/pages/data/tables/favorites.table.ts").favorites;
    grants: typeof import("./modules/spaces/data/tables/grants.table.ts").grants;
    links: typeof import("./modules/pages/data/tables/links.table.ts").links;
    notices: typeof import("./modules/inbox/data/tables/notices.table.ts").notices;
    pages: typeof import("./modules/pages/data/tables/pages.table.ts").pages;
    readings: typeof import("./modules/readings/data/tables/readings.table.ts").readings;
    receipts: typeof import("./modules/readings/data/tables/receipts.table.ts").receipts;
    shares: typeof import("./modules/pages/data/tables/shares.table.ts").shares;
    spaces: typeof import("./modules/spaces/data/tables/spaces.table.ts").spaces;
    texts: typeof import("./modules/pages/data/tables/texts.table.ts").texts;
    versions: typeof import("./modules/pages/data/tables/versions.table.ts").versions;
    visits: typeof import("./modules/pages/data/tables/visits.table.ts").visits;
  }
}
