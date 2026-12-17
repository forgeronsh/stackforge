CREATE TABLE "views" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ownerId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "teamId" TEXT,
  "shared" INTEGER NOT NULL,
  "filter" TEXT NOT NULL,
  "display" TEXT NOT NULL,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "views_ownerId" ON "views" ("ownerId");

CREATE INDEX "views_teamId" ON "views" ("teamId");

CREATE TABLE "favorites" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "sortOrder" REAL NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "favorites_personId_sortOrder" ON "favorites" ("personId", "sortOrder");
