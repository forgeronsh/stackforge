CREATE TABLE "customers" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "managerId" TEXT,
  "domain" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "customers_domain" ON "customers" ("domain");

CREATE TABLE "contacts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "customerId" TEXT,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "createdBy" TEXT
);

CREATE INDEX "contacts_customerId" ON "contacts" ("customerId");

CREATE UNIQUE INDEX "contacts_email_unique" ON "contacts" ("email");
