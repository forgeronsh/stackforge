CREATE TABLE "cycles" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "name" TEXT,
  "description" TEXT NOT NULL,
  "startsAt" TEXT NOT NULL,
  "endsAt" TEXT NOT NULL,
  "cooldownEndsAt" TEXT NOT NULL,
  "completedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "cycles_teamId_number" ON "cycles" ("teamId", "number");

CREATE TABLE "projects" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "color" TEXT NOT NULL,
  "teamIds" TEXT NOT NULL,
  "leadId" TEXT,
  "memberIds" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "startDate" TEXT,
  "targetDate" TEXT,
  "status" TEXT NOT NULL,
  "health" TEXT,
  "initiativeIds" TEXT NOT NULL,
  "startedAt" TEXT,
  "completedAt" TEXT,
  "canceledAt" TEXT,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE TABLE "milestones" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "projectId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "targetDate" TEXT,
  "position" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "milestones_projectId" ON "milestones" ("projectId");

CREATE TABLE "updates" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "projectId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "health" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "updates_projectId" ON "updates" ("projectId");

CREATE TABLE "initiatives" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "ownerId" TEXT,
  "status" TEXT NOT NULL,
  "targetDate" TEXT,
  "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
