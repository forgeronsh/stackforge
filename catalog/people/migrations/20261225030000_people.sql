CREATE TABLE "teams" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "minimum" INTEGER,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "people" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "memberId" TEXT,
  "name" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "teamId" TEXT REFERENCES "teams" ("id") ON DELETE SET NULL,
  "managerId" TEXT REFERENCES "people" ("id") ON DELETE SET NULL,
  "site" TEXT NOT NULL,
  "startOn" TEXT NOT NULL,
  "contract" TEXT,
  "contractEndOn" TEXT,
  "workTime" TEXT,
  "above" TEXT NOT NULL,
  "leaveOn" TEXT,
  "gone" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "people_teamId" ON "people" ("teamId");

CREATE INDEX "people_managerId" ON "people" ("managerId");

CREATE UNIQUE INDEX "people_memberId_unique" ON "people" ("memberId");

CREATE TABLE "profiles" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "email" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "pronouns" TEXT NOT NULL,
  "about" TEXT NOT NULL,
  "skills" TEXT NOT NULL,
  "clubs" TEXT NOT NULL,
  "birthday" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE UNIQUE INDEX "profiles_personId_unique" ON "profiles" ("personId");

CREATE TABLE "changes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "field" TEXT NOT NULL,
  "to" TEXT,
  "fromLabel" TEXT NOT NULL,
  "toLabel" TEXT NOT NULL,
  "on" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "changes_personId" ON "changes" ("personId");

CREATE INDEX "changes_state_on" ON "changes" ("state", "on");

CREATE TABLE "rules" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "counting" INTEGER NOT NULL,
  "paidPerMonth" REAL NOT NULL,
  "rttPerYear" INTEGER NOT NULL,
  "rttLost" INTEGER NOT NULL,
  "region" TEXT NOT NULL,
  "decide" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "leaves" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "kind" TEXT,
  "from" TEXT NOT NULL,
  "to" TEXT NOT NULL,
  "half" INTEGER NOT NULL,
  "days" REAL NOT NULL,
  "state" TEXT NOT NULL,
  "note" TEXT,
  "decidedBy" TEXT,
  "answer" TEXT,
  "certificateKey" TEXT,
  "before" TEXT,
  "cancelledAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "leaves_personId_from" ON "leaves" ("personId", "from");

CREATE INDEX "leaves_from" ON "leaves" ("from");

CREATE INDEX "leaves_state" ON "leaves" ("state");

CREATE TABLE "entries" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "days" REAL NOT NULL,
  "on" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "entries_personId_kind" ON "entries" ("personId", "kind");

CREATE TABLE "documents" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "fileKey" TEXT,
  "must" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "publishedOn" TEXT NOT NULL,
  "archived" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "readings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "documentId" TEXT NOT NULL REFERENCES "documents" ("id") ON DELETE CASCADE,
  "version" INTEGER NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "readings_personId" ON "readings" ("personId");

CREATE INDEX "readings_documentId_version" ON "readings" ("documentId", "version");

CREATE TABLE "papers" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "on" TEXT NOT NULL,
  "fileKey" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "papers_personId_on" ON "papers" ("personId", "on");

CREATE TABLE "checklists" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "steps" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "journeys" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL REFERENCES "people" ("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "on" TEXT NOT NULL,
  "checklist" TEXT NOT NULL,
  "cancelled" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "journeys_personId" ON "journeys" ("personId");

CREATE INDEX "journeys_cancelled_on" ON "journeys" ("cancelled", "on");

CREATE TABLE "steps" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "journeyId" TEXT NOT NULL REFERENCES "journeys" ("id") ON DELETE CASCADE,
  "phase" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "ownerId" TEXT REFERENCES "people" ("id") ON DELETE SET NULL,
  "due" TEXT NOT NULL,
  "done" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "steps_journeyId_position" ON "steps" ("journeyId", "position");

CREATE INDEX "steps_ownerId" ON "steps" ("ownerId");

CREATE TABLE "posts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "posts_at" ON "posts" ("at");

CREATE TABLE "likes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "postId" TEXT NOT NULL REFERENCES "posts" ("id") ON DELETE CASCADE,
  "memberId" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "likes_postId" ON "likes" ("postId");
