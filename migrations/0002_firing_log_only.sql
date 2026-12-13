-- The portal now only tracks each member's firings (the bisque log and the
-- kiln). Membership tiers and their history, monthly statements, payment
-- details, posts and the calendar are removed.

drop table if exists event_rsvps;
drop table if exists events;
drop table if exists post_likes;
drop table if exists comments;
drop table if exists posts;
drop table if exists membership_periods; -- its triggers go with it

drop trigger if exists profiles_reset_payment_verification;
alter table profiles drop column tier;
alter table profiles drop column payment_method;
alter table profiles drop column payment_handle;
alter table profiles drop column payment_verified;
alter table profiles drop column bio;

-- Registering a member is just their email (and optionally name).
alter table member_registrations drop column tier;
alter table member_registrations drop column starts_on;
