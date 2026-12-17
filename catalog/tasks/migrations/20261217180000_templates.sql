CREATE TABLE "templates" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT,
  "name" TEXT NOT NULL,
  "fields" TEXT NOT NULL,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "templates_teamId" ON "templates" ("teamId");

CREATE TABLE "recurrences" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT NOT NULL,
  "fields" TEXT NOT NULL,
  "every" TEXT NOT NULL,
  "startsOn" TEXT NOT NULL,
  "hour" INTEGER NOT NULL,
  "creatorId" TEXT NOT NULL,
  "nextAt" TEXT NOT NULL,
  "filed" INTEGER NOT NULL,
  "lastIssueId" TEXT,
  "pausedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "recurrences_teamId" ON "recurrences" ("teamId");

CREATE INDEX "recurrences_nextAt" ON "recurrences" ("nextAt");
