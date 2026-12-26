CREATE TABLE "spaces" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "stamp" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "approval" INTEGER NOT NULL,
  "verifyMonths" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "grants" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "spaceId" TEXT NOT NULL REFERENCES "spaces" ("id") ON DELETE CASCADE,
  "subject" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "grants_spaceId_subject_unique" ON "grants" ("spaceId", "subject");
