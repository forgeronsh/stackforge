-- Expand only: the previous version keeps working on this schema.
ALTER TABLE "deals" ADD COLUMN "ownerId" TEXT;
ALTER TABLE "deals" ADD COLUMN "probability" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "deals_ownerId" ON "deals" ("ownerId");
