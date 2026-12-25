-- Integritetshändelserna (CAT-192): beside the consents, every account export and every removed
-- vehicle, for the person who did it. A consent is kept once per version of what was shown, so
-- the version is its text's; an export or a removal happens many times, and its version is when.
-- Nothing about what was removed is kept, and the events go with the account (CAT-193).
ALTER TABLE privacy_event
    DROP CONSTRAINT privacy_event_kind_check,
    ADD CONSTRAINT privacy_event_kind_check
        CHECK (kind IN ('ai_reading_consent', 'web_search_consent', 'account_export',
                        'vehicle_removed'));
