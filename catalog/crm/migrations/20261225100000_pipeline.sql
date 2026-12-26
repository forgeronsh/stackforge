CREATE TABLE "stages" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "position" REAL NOT NULL,
  "odds" INTEGER NOT NULL,
  "stall" INTEGER NOT NULL,
  "end" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "stages_deletedAt" ON "stages" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "stages_deletedWith" ON "stages" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "settings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "reasons" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "changeDeals" TEXT NOT NULL,
  "manage" TEXT NOT NULL,
  "replyTo" TEXT,
  "showName" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "targets" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "amount" REAL NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
