CREATE TABLE "greetings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "saidAt" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "greetings_saidAt" ON "greetings" ("saidAt");
