CREATE TABLE "notes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "authorId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "tags" TEXT NOT NULL,
  "visibility" TEXT NOT NULL,
  "pinned" INTEGER NOT NULL,
  "trashedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "notes_authorId" ON "notes" ("authorId");

CREATE INDEX "notes_trashedAt" ON "notes" ("trashedAt");
