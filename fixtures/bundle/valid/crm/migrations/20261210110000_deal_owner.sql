ALTER TABLE deals ADD COLUMN owner_id TEXT;
CREATE INDEX deals_stage ON deals(stage);
