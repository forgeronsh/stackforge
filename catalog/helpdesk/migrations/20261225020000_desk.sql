CREATE TABLE "inboxes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "signature" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "labels" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "replies" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "folder" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "uses" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "replies_deletedAt" ON "replies" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "replies_deletedWith" ON "replies" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "rules" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "when" TEXT NOT NULL,
  "conditions" TEXT NOT NULL,
  "steps" TEXT NOT NULL,
  "on" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "rules_deletedAt" ON "rules" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "rules_deletedWith" ON "rules" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "times" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "reply" TEXT NOT NULL,
  "hours" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
