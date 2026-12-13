-- Piece numbers are written on paper as proof of payment, so a number is
-- never handed out twice, even after a member removes the entry that had it.
-- The Worker bumps this counter and uses its value in the same batch as each
-- insert.
create table counters (
  name text primary key,
  value integer not null
);

insert into counters (name, value)
values ('piece_number', (select coalesce(max(piece_number), 0) from pieces));

-- When a member last changed an entry, so the studio can see whether it was
-- edited after it was logged (and paid for).
alter table pieces add column edited_at text;

create trigger pieces_stamp_edited_at
after update of title, description, length_in, width_in, height_in, firing_type on pieces
begin
  update pieces set edited_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = new.id;
end;
