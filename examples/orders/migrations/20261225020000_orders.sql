CREATE TABLE "orders" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "item" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "readyBy" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);
