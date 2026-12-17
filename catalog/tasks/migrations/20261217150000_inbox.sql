CREATE TABLE "notifications" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL,
  "issueId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "readAt" TEXT,
  "archivedAt" TEXT,
  "snoozedUntil" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "notifications_personId_at" ON "notifications" ("personId", "at");
