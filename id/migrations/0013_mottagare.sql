-- TOKEN-31. A random identifier per connection, independent of the key and service address.
ALTER TABLE own_ai ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE token_reservation ADD COLUMN ai_revision text;
