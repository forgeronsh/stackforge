CREATE TABLE "lists" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "steps" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "lists_deletedAt" ON "lists" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "lists_deletedWith" ON "lists" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "listed" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "listId" TEXT NOT NULL REFERENCES "lists" ("id") ON DELETE CASCADE,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "stepId" TEXT NOT NULL,
  "position" REAL NOT NULL,
  "note" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "listed_companyId" ON "listed" ("companyId");

CREATE UNIQUE INDEX "listed_listId_companyId_unique" ON "listed" ("listId", "companyId") WHERE "deletedAt" IS NULL;

CREATE INDEX "listed_deletedAt" ON "listed" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "listed_deletedWith" ON "listed" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "views" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "page" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "filters" TEXT NOT NULL,
  "layout" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "shared" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "views_ownerId" ON "views" ("ownerId");
