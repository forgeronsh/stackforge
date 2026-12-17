CREATE TABLE "issues" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "teamId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "priority" INTEGER NOT NULL,
  "estimate" INTEGER,
  "assigneeId" TEXT,
  "labelIds" TEXT NOT NULL,
  "dueDate" TEXT,
  "parentId" TEXT,
  "projectId" TEXT,
  "milestoneId" TEXT,
  "cycleId" TEXT,
  "links" TEXT NOT NULL,
  "statusId" TEXT NOT NULL,
  "family" TEXT NOT NULL,
  "creatorId" TEXT NOT NULL,
  "subscriberIds" TEXT NOT NULL,
  "sortOrder" REAL NOT NULL,
  "source" TEXT,
  "sla" TEXT,
  "duplicateOfId" TEXT,
  "snoozedUntil" TEXT,
  "startedAt" TEXT,
  "completedAt" TEXT,
  "canceledAt" TEXT,
  "archivedAt" TEXT,
  "trashedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "issues_teamId_family" ON "issues" ("teamId", "family");

CREATE INDEX "issues_teamId_number" ON "issues" ("teamId", "number");

CREATE INDEX "issues_assigneeId" ON "issues" ("assigneeId");

CREATE INDEX "issues_parentId" ON "issues" ("parentId");

CREATE INDEX "issues_projectId" ON "issues" ("projectId");

CREATE INDEX "issues_cycleId" ON "issues" ("cycleId");

CREATE TABLE "identifiers" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "issueId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "identifiers_issueId" ON "identifiers" ("issueId");

CREATE INDEX "identifiers_teamId_number" ON "identifiers" ("teamId", "number");

CREATE TABLE "relations" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "kind" TEXT NOT NULL,
  "fromId" TEXT NOT NULL,
  "toId" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "relations_fromId" ON "relations" ("fromId");

CREATE INDEX "relations_toId" ON "relations" ("toId");

CREATE TABLE "comments" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "issueId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "parentId" TEXT,
  "editedAt" TEXT,
  "deletedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "comments_issueId" ON "comments" ("issueId");

CREATE TABLE "history" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "issueId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "changes" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "history_issueId" ON "history" ("issueId");
