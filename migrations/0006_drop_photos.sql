-- No photos on logged firings: drop the unused column. (The R2 bucket that
-- held them is removed too.)
alter table pieces drop column photo_paths;
