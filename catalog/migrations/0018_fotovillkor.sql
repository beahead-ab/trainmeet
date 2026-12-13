-- A photo can wait across restarts. A pre-migration card has no proof of
-- approval for today's recipient and must wait for an explicit new decision.
ALTER TABLE batch_card
    ADD COLUMN ai_terms text,
    ADD COLUMN ai_person uuid REFERENCES owner (id) ON DELETE SET NULL,
    ADD COLUMN ai_picture text;
