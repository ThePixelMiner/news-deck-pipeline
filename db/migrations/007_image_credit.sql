-- Every card gets a photo: when the outlets have none, the pipeline finds a free one (Wikimedia Commons,
-- Openverse) from a short search phrase the writer suggests, and keeps its credit to show on the card.
alter table cards add column if not exists image_query text;
alter table cards add column if not exists image_credit text;
