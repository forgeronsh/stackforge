CREATE TABLE "snapshots" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "cycleId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "unit" TEXT NOT NULL,
  "scope" REAL NOT NULL,
  "started" REAL NOT NULL,
  "completed" REAL NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "snapshots_cycleId" ON "snapshots" ("cycleId");
