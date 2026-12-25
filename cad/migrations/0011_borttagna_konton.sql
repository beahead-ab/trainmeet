-- KONTO-31, ID7, ID13: the owners TrainMeet ID has removed, a person or a club, until the last of
-- what was theirs is gone from CAD: a photo the store did not delete is tried again, and a module
-- that someone else's assembly has pinned keeps its outline there. Only the id, never a name.
CREATE TABLE removed_owner (
    id uuid PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX drawing_job_owner ON drawing_job (person_id);
CREATE INDEX module_version_saved_by ON module_version (saved_by);
