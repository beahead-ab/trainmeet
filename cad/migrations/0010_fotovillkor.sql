-- A job may outlive the session and the AI connection. No default consent
-- for older queued jobs. The owner can approve the same photo again.
ALTER TABLE photo_job ADD COLUMN ai_terms text;
