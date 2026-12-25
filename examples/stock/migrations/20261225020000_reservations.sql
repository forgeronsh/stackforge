CREATE TABLE "reservations" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "item" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
