-- The studio sets the firing prices (dollars per cubic inch) on the Members
-- page. Each firing keeps the rate it was logged at, so changing a price
-- only affects firings logged afterwards, never past totals or unsent bills.

insert into settings (key, value) values
  ('rate_bisque', '0.06'),
  ('rate_additional_glaze', '0.03');

alter table pieces add column rate real;
update pieces set rate = case firing_type when 'bisque' then 0.06 else 0.03 end;

create trigger pieces_set_rate_insert
after insert on pieces
begin
  update pieces
  set rate = (select cast(value as real) from settings where key = 'rate_' || new.firing_type)
  where id = new.id;
end;

-- Switching an entry to the other kind of firing charges that kind's
-- current rate; any other edit keeps the rate it was logged at.
create trigger pieces_set_rate_update
after update of firing_type on pieces
when new.firing_type <> old.firing_type
begin
  update pieces
  set rate = (select cast(value as real) from settings where key = 'rate_' || new.firing_type)
  where id = new.id;
end;
