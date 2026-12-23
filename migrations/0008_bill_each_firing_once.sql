-- Bills cover the firings that haven't been billed yet, so a member can get
-- more than one in a month (one sent early, then one at month's end). Each
-- firing records the bill it was on.

create table bills_new (
  id text primary key default (lower(hex(randomblob(16)))),
  user_id text not null references users on delete cascade,
  month text not null check (month like '____-__'), -- "2026-12", New York months
  firing_count integer not null,
  total_cents integer not null,
  details text, -- the itemized lines as sent (JSON), for resending; null on bills from before this
  sent_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resent_at text
);
insert into bills_new (user_id, month, firing_count, total_cents, sent_at)
  select user_id, month, firing_count, total_cents, sent_at from monthly_bills;
drop table monthly_bills;
alter table bills_new rename to monthly_bills;
create index monthly_bills_month_idx on monthly_bills (month, user_id);

alter table pieces add column bill_id text references monthly_bills on delete set null;

-- Firings on the bills already sent (all in December 2026, so New York is
-- five hours behind UTC).
update pieces set bill_id = (
  select b.id from monthly_bills b
  where b.user_id = pieces.user_id
    and b.month = strftime('%Y-%m', pieces.submitted_at, '-5 hours')
    and pieces.submitted_at <= b.sent_at
);
