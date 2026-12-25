-- Var fordonet står på träffen, och inställningarna för nya fordon och etiketterna (C20).
--
-- spot is the owner's own words when the vehicle is ticked in at the meet, such as the station and the track.
-- It goes with the tick: taken away with it, and never shown to anyone else.
ALTER TABLE meet_tick
    ADD COLUMN spot text NOT NULL DEFAULT '' CHECK (length(spot) <= 80);

-- default_scale is what a new vehicle starts with; label_mark is the owner's mark on the QR
-- label. Both are empty until the owner chooses.
ALTER TABLE owner
    ADD COLUMN default_scale text NOT NULL DEFAULT '' CHECK (length(default_scale) <= 12),
    ADD COLUMN label_mark text NOT NULL DEFAULT '' CHECK (length(label_mark) <= 40);
