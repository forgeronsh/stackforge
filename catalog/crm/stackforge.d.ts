// Written by Stackforge from the tables of the app: commit it, do not edit it.
export {};

declare module "@stackforge/sdk" {
  interface AppTables {
    activity: typeof import("./modules/records/data/tables/activity.table.ts").activity;
    companies: typeof import("./modules/records/data/tables/companies.table.ts").companies;
    deals: typeof import("./modules/records/data/tables/deals.table.ts").deals;
    issues: typeof import("./modules/records/data/tables/issues.table.ts").issues;
    listed: typeof import("./modules/lists/data/tables/listed.table.ts").listed;
    lists: typeof import("./modules/lists/data/tables/lists.table.ts").lists;
    people: typeof import("./modules/records/data/tables/people.table.ts").people;
    settings: typeof import("./modules/pipeline/data/tables/settings.table.ts").settings;
    stages: typeof import("./modules/pipeline/data/tables/stages.table.ts").stages;
    steps: typeof import("./modules/records/data/tables/steps.table.ts").steps;
    targets: typeof import("./modules/pipeline/data/tables/targets.table.ts").targets;
    views: typeof import("./modules/lists/data/tables/views.table.ts").views;
  }
}
