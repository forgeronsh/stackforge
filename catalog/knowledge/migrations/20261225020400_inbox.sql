CREATE TABLE "notices" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "actorId" TEXT NOT NULL,
  "commentId" TEXT,
  "text" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "doneAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "notices_pageId" ON "notices" ("pageId");

CREATE INDEX "notices_personId_doneAt_at" ON "notices" ("personId", "doneAt", "at");
