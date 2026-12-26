ALTER TABLE "versions" ADD COLUMN "withIds" TEXT NOT NULL DEFAULT '[]';

-- Where the words of a comment stand is said by the text itself, not by a count of characters any
-- more ("anchor"): the comments written before find their words again by what they quote.
ALTER TABLE "comments" ADD COLUMN "letters" TEXT;
