CREATE TABLE "request_types" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "line" TEXT NOT NULL,
  "ownerId" TEXT,
  "fields" TEXT NOT NULL,
  "rules" TEXT NOT NULL,
  "after" TEXT NOT NULL,
  "group" TEXT NOT NULL,
  "icon" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "live" INTEGER NOT NULL,
  "words" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "setups" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "roles" TEXT NOT NULL,
  "managers" TEXT NOT NULL,
  "answerIn" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
