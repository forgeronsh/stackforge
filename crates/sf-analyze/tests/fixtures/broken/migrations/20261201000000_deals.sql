CREATE TABLE "deals" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "legacy" TEXT
);
CREATE TABLE "imports" ("id" TEXT PRIMARY KEY NOT NULL, "raw" TEXT);
CREATE INDEX "deals_stage" ON "deals" ("stage");
