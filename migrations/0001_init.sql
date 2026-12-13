-- Members portal schema for Cloudflare D1 (SQLite).
-- The final state of the old supabase/migrations, ported to SQLite. Who can
-- read or change each table (the old row-level security) is enforced by the
-- Worker in worker/policies.js; the checks and triggers here keep the data
-- consistent whichever way it's changed (the Worker or the D1 console).
-- Timestamps are ISO 8601 UTC strings; dates are 'YYYY-MM-DD'.

-- Accounts and logins --------------------------------------------------------

create table users (
  id text primary key,
  email text not null unique collate nocase,
  password_hash text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Only a SHA-256 hash of each session token is stored.
create table sessions (
  token_hash text primary key,
  user_id text not null references users on delete cascade,
  expires_at text not null
);
create index sessions_user_idx on sessions (user_id);

-- "Forgot password?" links, single use.
create table password_resets (
  token_hash text primary key,
  user_id text not null references users on delete cascade,
  expires_at text not null
);

-- Profiles -------------------------------------------------------------------

create table profiles (
  id text primary key references users on delete cascade,
  full_name text check (length(full_name) <= 100),
  email text,
  tier text check (tier in ('tier_1', 'tier_2', 'tier_3')),
  payment_method text check (payment_method in ('venmo', 'zelle')),
  payment_handle text check (length(payment_handle) <= 100),
  pronouns text check (length(pronouns) <= 50),
  bio text check (length(bio) <= 1000),
  payment_verified integer not null default 0,
  is_admin integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A new payment method or handle needs verifying again, unless the same
-- update also sets payment_verified (the studio editing in the D1 console).
create trigger profiles_reset_payment_verification
after update of payment_method, payment_handle on profiles
when (new.payment_method is not old.payment_method
      or new.payment_handle is not old.payment_handle)
  and new.payment_verified is old.payment_verified
begin
  update profiles set payment_verified = 0 where id = new.id;
end;

-- Studio registrations: only registered emails can create an account.
create table member_registrations (
  email text primary key check (email = lower(trim(email)) and email like '%_@_%'),
  full_name text check (length(full_name) <= 100),
  tier text not null check (tier in ('tier_1', 'tier_2', 'tier_3')),
  starts_on text not null,
  registered_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Tier history ---------------------------------------------------------------

create table membership_periods (
  id text primary key,
  user_id text not null references profiles on delete cascade,
  tier text not null check (tier in ('tier_1', 'tier_2', 'tier_3')),
  starts_on text not null,
  ends_on text check (ends_on >= starts_on), -- null while it's the current tier
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index membership_periods_user_idx on membership_periods (user_id, starts_on);

-- At most one current (open) period per member.
create unique index membership_periods_one_open_idx
  on membership_periods (user_id) where ends_on is null;

-- A member can't be on two tiers on the same day.
create trigger membership_periods_no_overlap_insert
before insert on membership_periods
when exists (
  select 1 from membership_periods p
  where p.user_id = new.user_id
    and p.starts_on <= coalesce(new.ends_on, '9999-12-31')
    and new.starts_on <= coalesce(p.ends_on, '9999-12-31')
)
begin
  select raise(abort, 'membership_periods_no_overlap');
end;

create trigger membership_periods_no_overlap_update
before update of user_id, starts_on, ends_on on membership_periods
when exists (
  select 1 from membership_periods p
  where p.user_id = new.user_id and p.id <> new.id
    and p.starts_on <= coalesce(new.ends_on, '9999-12-31')
    and new.starts_on <= coalesce(p.ends_on, '9999-12-31')
)
begin
  select raise(abort, 'membership_periods_no_overlap');
end;

-- profiles.tier follows the open period.
create trigger membership_periods_sync_tier_insert
after insert on membership_periods
begin
  update profiles
  set tier = (select tier from membership_periods where user_id = new.user_id and ends_on is null)
  where id = new.user_id;
end;

create trigger membership_periods_sync_tier_update
after update on membership_periods
begin
  update profiles
  set tier = (select tier from membership_periods where user_id = new.user_id and ends_on is null)
  where id = new.user_id;
end;

create trigger membership_periods_sync_tier_delete
after delete on membership_periods
begin
  update profiles
  set tier = (select tier from membership_periods where user_id = old.user_id and ends_on is null)
  where id = old.user_id;
end;

-- Bisque log -------------------------------------------------------------------

create table pieces (
  id text primary key,
  piece_number integer not null unique, -- studio-wide #0001, #0002…
  user_id text not null references users on delete cascade,
  title text not null check (length(title) between 1 and 120),
  description text check (length(description) <= 2000),
  length_in real not null check (length_in > 0),
  width_in real not null check (width_in > 0),
  height_in real not null check (height_in > 0),
  photo_paths text not null default '[]' check (json_array_length(photo_paths) <= 4),
  status text not null default 'submitted'
    check (status in ('submitted', 'in_kiln', 'ready_for_pickup')),
  submitted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  bisque_fired_at text -- when the piece became ready for pickup
);
create index pieces_user_id_idx on pieces (user_id);

create trigger pieces_stamp_bisque_fired_at
after update of status on pieces
begin
  update pieces
  set bisque_fired_at = case
    when new.status = 'ready_for_pickup'
      then coalesce(new.bisque_fired_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    else null
  end
  where id = new.id;
end;

-- Members home: posts, comments, likes, calendar ---------------------------------

create table posts (
  id text primary key,
  author_id text not null references profiles on delete cascade,
  body text not null check (length(trim(body)) between 1 and 5000),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text
);
create index posts_created_at_idx on posts (created_at desc);

create trigger posts_touch_updated_at
after update of body on posts
begin
  update posts set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = new.id;
end;

create table comments (
  id text primary key,
  post_id text not null references posts on delete cascade,
  author_id text not null references profiles on delete cascade,
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index comments_post_id_idx on comments (post_id, created_at);

create table post_likes (
  post_id text not null references posts on delete cascade,
  user_id text not null references profiles on delete cascade,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (post_id, user_id)
);

create table events (
  id text primary key,
  created_by text not null references profiles on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120),
  description text check (length(description) <= 2000),
  starts_at text not null,
  ends_at text check (ends_at >= starts_at),
  is_studio_event integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index events_starts_at_idx on events (starts_at);

-- Events created by a studio admin are studio events; everyone else's are
-- member events.
create trigger events_set_studio_event_insert
after insert on events
begin
  update events
  set is_studio_event = coalesce((select is_admin from profiles where id = new.created_by), 0)
  where id = new.id;
end;

create trigger events_set_studio_event_update
after update of title, description, starts_at, ends_at, is_studio_event on events
when new.is_studio_event is not coalesce((select is_admin from profiles where id = new.created_by), 0)
begin
  update events
  set is_studio_event = coalesce((select is_admin from profiles where id = new.created_by), 0)
  where id = new.id;
end;

create table event_rsvps (
  event_id text not null references events on delete cascade,
  user_id text not null references profiles on delete cascade,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (event_id, user_id)
);
