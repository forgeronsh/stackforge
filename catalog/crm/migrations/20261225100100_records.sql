CREATE TABLE "companies" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "website" TEXT,
  "what" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "size" TEXT,
  "ownerId" TEXT,
  "lastAt" TEXT,
  "custom" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "companies_name" ON "companies" ("name");

CREATE INDEX "companies_ownerId" ON "companies" ("ownerId");

CREATE INDEX "companies_type" ON "companies" ("type");

CREATE UNIQUE INDEX "companies_website_unique" ON "companies" ("website") WHERE "deletedAt" IS NULL;

CREATE INDEX "companies_deletedAt" ON "companies" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "companies_deletedWith" ON "companies" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "people" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "email" TEXT,
  "phone" TEXT NOT NULL,
  "decides" INTEGER NOT NULL,
  "lastAt" TEXT,
  "custom" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "people_companyId" ON "people" ("companyId");

CREATE INDEX "people_name" ON "people" ("name");

CREATE UNIQUE INDEX "people_email_unique" ON "people" ("email") WHERE "deletedAt" IS NULL;

CREATE INDEX "people_deletedAt" ON "people" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "people_deletedWith" ON "people" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "deals" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "personIds" TEXT NOT NULL,
  "value" REAL NOT NULL,
  "stageId" TEXT NOT NULL,
  "position" REAL NOT NULL,
  "ownerId" TEXT,
  "closeOn" TEXT,
  "source" TEXT,
  "since" TEXT NOT NULL,
  "reason" TEXT,
  "closedOn" TEXT,
  "custom" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "deals_stageId_position" ON "deals" ("stageId", "position");

CREATE INDEX "deals_companyId" ON "deals" ("companyId");

CREATE INDEX "deals_ownerId" ON "deals" ("ownerId");

CREATE INDEX "deals_closedOn" ON "deals" ("closedOn");

CREATE INDEX "deals_deletedAt" ON "deals" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "deals_deletedWith" ON "deals" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "steps" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "dealId" TEXT REFERENCES "deals" ("id") ON DELETE CASCADE,
  "personId" TEXT REFERENCES "people" ("id") ON DELETE CASCADE,
  "dueOn" TEXT,
  "ownerId" TEXT NOT NULL,
  "doneAt" TEXT,
  "entryId" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "steps_ownerId_doneAt" ON "steps" ("ownerId", "doneAt");

CREATE INDEX "steps_companyId" ON "steps" ("companyId");

CREATE INDEX "steps_dealId" ON "steps" ("dealId");

CREATE INDEX "steps_personId" ON "steps" ("personId");

CREATE INDEX "steps_deletedAt" ON "steps" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "steps_deletedWith" ON "steps" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "activity" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "kind" TEXT NOT NULL,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "dealId" TEXT REFERENCES "deals" ("id") ON DELETE CASCADE,
  "personIds" TEXT NOT NULL,
  "authorId" TEXT,
  "at" TEXT NOT NULL,
  "title" TEXT,
  "body" TEXT,
  "fromStage" TEXT,
  "toStage" TEXT,
  "sender" TEXT,
  "unproven" INTEGER NOT NULL,
  "waiting" INTEGER NOT NULL,
  "mailId" TEXT,
  "mailIssue" TEXT,
  "before" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "activity_companyId_at" ON "activity" ("companyId", "at");

CREATE INDEX "activity_dealId_at" ON "activity" ("dealId", "at");

CREATE INDEX "activity_waiting" ON "activity" ("waiting");

CREATE INDEX "activity_mailId" ON "activity" ("mailId");

CREATE INDEX "activity_deletedAt" ON "activity" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "activity_deletedWith" ON "activity" ("deletedWith") WHERE "deletedWith" IS NOT NULL;

CREATE TABLE "issues" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "companyId" TEXT NOT NULL REFERENCES "companies" ("id") ON DELETE CASCADE,
  "dealId" TEXT REFERENCES "deals" ("id") ON DELETE CASCADE,
  "personId" TEXT REFERENCES "people" ("id") ON DELETE CASCADE,
  "authorId" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT,
  "deletedAt" TEXT,
  "deletedBy" TEXT,
  "deletedWith" TEXT
);

CREATE INDEX "issues_companyId" ON "issues" ("companyId");

CREATE INDEX "issues_dealId" ON "issues" ("dealId");

CREATE INDEX "issues_personId" ON "issues" ("personId");

CREATE INDEX "issues_deletedAt" ON "issues" ("deletedAt") WHERE "deletedAt" IS NOT NULL;

CREATE INDEX "issues_deletedWith" ON "issues" ("deletedWith") WHERE "deletedWith" IS NOT NULL;
