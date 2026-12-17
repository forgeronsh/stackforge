DROP INDEX "deals_stage";
CREATE TRIGGER "deals_guard" BEFORE INSERT ON "deals" BEGIN SELECT RAISE(ABORT, 'closed'); END;
