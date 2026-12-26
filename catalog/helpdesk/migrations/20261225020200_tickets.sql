CREATE TABLE "tickets" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "number" INTEGER NOT NULL,
  "subject" TEXT NOT NULL,
  "inboxId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "customerId" TEXT,
  "state" TEXT NOT NULL,
  "assigneeId" TEXT,
  "priority" INTEGER NOT NULL,
  "labelIds" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "openedAt" TEXT NOT NULL,
  "lastAt" TEXT NOT NULL,
  "lastInAt" TEXT,
  "askedAt" TEXT,
  "replyDue" TEXT,
  "firstReplyAt" TEXT,
  "waitingSince" TEXT,
  "snoozedUntil" TEXT,
  "solvedAt" TEXT,
  "spam" INTEGER NOT NULL,
  "mergedIntoId" TEXT,
  "issue" TEXT,
  "ruled" TEXT NOT NULL,
  "rev" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "tickets_state_replyDue" ON "tickets" ("state", "replyDue");

CREATE INDEX "tickets_assigneeId_state" ON "tickets" ("assigneeId", "state");

CREATE INDEX "tickets_inboxId_state" ON "tickets" ("inboxId", "state");

CREATE INDEX "tickets_customerId" ON "tickets" ("customerId");

CREATE UNIQUE INDEX "tickets_number_unique" ON "tickets" ("number");

CREATE TABLE "messages" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ticketId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "authorId" TEXT,
  "text" TEXT NOT NULL,
  "files" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "sendAt" TEXT,
  "sentAt" TEXT,
  "mailId" TEXT,
  "side" TEXT,
  "mentionIds" TEXT NOT NULL,
  "waited" REAL,
  "onTime" INTEGER,
  "first" INTEGER NOT NULL,
  "customerId" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "messages_ticketId_at" ON "messages" ("ticketId", "at");

CREATE INDEX "messages_kind_at" ON "messages" ("kind", "at");

CREATE INDEX "messages_mailId" ON "messages" ("mailId");

CREATE TABLE "readings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ticketId" TEXT NOT NULL,
  "personId" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "readings_personId" ON "readings" ("personId");

CREATE TABLE "changes" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personId" TEXT NOT NULL,
  "at" TEXT NOT NULL,
  "before" TEXT NOT NULL,
  "messageIds" TEXT NOT NULL,
  "moved" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "changes_at" ON "changes" ("at");
