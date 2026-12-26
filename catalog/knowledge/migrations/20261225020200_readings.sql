CREATE TABLE "readings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "subject" TEXT NOT NULL,
  "askedBy" TEXT NOT NULL,
  "askedAt" TEXT NOT NULL,
  "dueOn" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "readings_pageId_subject_unique" ON "readings" ("pageId", "subject");

CREATE TABLE "receipts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "readingId" TEXT NOT NULL REFERENCES "readings" ("id") ON DELETE CASCADE,
  "personId" TEXT NOT NULL,
  "readAt" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "receipts_readingId_personId_unique" ON "receipts" ("readingId", "personId");
