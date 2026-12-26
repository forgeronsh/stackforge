CREATE TABLE "pages" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "spaceId" TEXT REFERENCES "spaces" ("id"),
  "parentId" TEXT REFERENCES "pages" ("id") ON DELETE CASCADE,
  "position" REAL NOT NULL,
  "title" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "requestedBy" TEXT,
  "verifiedBy" TEXT,
  "verifiedUntil" TEXT,
  "locked" INTEGER NOT NULL,
  "collection" TEXT,
  "tag" TEXT,
  "editedAt" TEXT NOT NULL,
  "editedBy" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "pages_spaceId_position" ON "pages" ("spaceId", "position");

CREATE INDEX "pages_parentId" ON "pages" ("parentId");

CREATE INDEX "pages_deletedAt" ON "pages" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "pages_deletedWith" ON "pages" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "texts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "texts_pageId_unique" ON "texts" ("pageId");

CREATE TABLE "versions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "number" INTEGER NOT NULL,
  "authorId" TEXT NOT NULL,
  "startedAt" TEXT NOT NULL,
  "savedAt" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "name" TEXT,
  "content" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "versions_pageId_number_unique" ON "versions" ("pageId", "number");

CREATE TABLE "shares" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "personId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "shares_personId" ON "shares" ("personId");

CREATE UNIQUE INDEX "shares_pageId_personId_unique" ON "shares" ("pageId", "personId");

CREATE TABLE "links" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "fromId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "toId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "links_toId" ON "links" ("toId");

CREATE UNIQUE INDEX "links_fromId_toId_unique" ON "links" ("fromId", "toId");

CREATE TABLE "favorites" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "favorites_pageId" ON "favorites" ("pageId");

CREATE UNIQUE INDEX "favorites_personId_pageId_unique" ON "favorites" ("personId", "pageId");

CREATE TABLE "visits" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pageId" TEXT NOT NULL REFERENCES "pages" ("id") ON DELETE CASCADE,
  "personId" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "times" INTEGER NOT NULL,
  "lastAt" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "visits_pageId_month" ON "visits" ("pageId", "month");

CREATE INDEX "visits_personId_lastAt" ON "visits" ("personId", "lastAt");
