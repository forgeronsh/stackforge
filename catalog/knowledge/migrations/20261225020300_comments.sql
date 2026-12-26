CREATE TABLE "comments" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "threadId" TEXT REFERENCES "comments" ("id") ON DELETE CASCADE,
  "authorId" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "quote" TEXT,
  "anchor" TEXT,
  "at" TEXT NOT NULL,
  "editedAt" TEXT,
  "settledAt" TEXT,
  "settledBy" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "comments_threadId" ON "comments" ("threadId");

CREATE INDEX "comments_pageId_at" ON "comments" ("pageId", "at");
