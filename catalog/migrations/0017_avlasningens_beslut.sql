-- CAT-145. A validated photo answer accepted under lock, before asking ID to draw.
-- Leave status pending until ID confirms payment or release. A restart can then
-- finish the same reading without a second AI call or a second charge.
ALTER TABLE reading ADD COLUMN accepted jsonb,
    ADD CONSTRAINT reading_accepted CHECK (
        accepted IS NULL OR
        (kind = 'image' AND status = 'pending' AND reservation IS NOT NULL)
    );
