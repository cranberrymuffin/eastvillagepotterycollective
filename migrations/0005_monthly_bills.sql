-- Monthly bills: on the 1st, each member who logged firings last month is
-- emailed what they owe. The studio sets where to pay (its Zelle ID) on the
-- Members page.

create table settings (
  key text primary key,
  value text not null default ''
);

insert into settings (key, value) values ('zelle_id', '');

-- One row per member per month billed, so a bill is never sent twice and
-- the studio can see who was billed and for how much.
create table monthly_bills (
  user_id text not null references users on delete cascade,
  month text not null check (month like '____-__'), -- "2026-12", New York months
  firing_count integer not null,
  total_cents integer not null,
  sent_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (user_id, month)
);
