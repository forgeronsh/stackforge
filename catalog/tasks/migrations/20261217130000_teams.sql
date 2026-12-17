CREATE TABLE "teams" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "private" INTEGER NOT NULL,
  "memberIds" TEXT NOT NULL,
  "leadId" TEXT,
  "defaultStatusId" TEXT NOT NULL,
  "settings" TEXT NOT NULL,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "teams_key" ON "teams" ("key");

CREATE TABLE "statuses" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "family" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "statuses_teamId" ON "statuses" ("teamId");

CREATE TABLE "labels" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT,
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "isGroup" INTEGER NOT NULL,
  "parentId" TEXT,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "labels_teamId" ON "labels" ("teamId");
