CREATE TABLE "requests" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "num" TEXT,
  "typeId" TEXT NOT NULL,
  "typeName" TEXT NOT NULL,
  "icon" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "byId" TEXT NOT NULL,
  "ownerId" TEXT,
  "status" TEXT NOT NULL,
  "amount" REAL,
  "days" INTEGER,
  "values" TEXT NOT NULL,
  "files" TEXT NOT NULL,
  "fields" TEXT NOT NULL,
  "rules" TEXT NOT NULL,
  "after" TEXT NOT NULL,
  "steps" TEXT NOT NULL,
  "waitingIds" TEXT NOT NULL,
  "askedIds" TEXT NOT NULL,
  "round" INTEGER NOT NULL,
  "sentAt" TEXT,
  "dueAt" TEXT,
  "remindedAt" TEXT,
  "closedAt" TEXT,
  "backById" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "requests_byId" ON "requests" ("byId");

CREATE INDEX "requests_status" ON "requests" ("status");

CREATE INDEX "requests_typeId_status" ON "requests" ("typeId", "status");

CREATE TABLE "notes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "requestId" TEXT NOT NULL,
  "byId" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "notes_requestId_at" ON "notes" ("requestId", "at");
