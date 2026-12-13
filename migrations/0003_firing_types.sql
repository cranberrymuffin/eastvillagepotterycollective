-- Members log each firing themselves; the studio no longer moves pieces
-- through kiln stages. Each entry is either a bisque firing ($0.06/in³,
-- which covers the first glaze firing) or an additional glaze firing
-- ($0.03/in³). The rates live in members/studio.js.

drop trigger if exists pieces_stamp_bisque_fired_at;
alter table pieces drop column status;
alter table pieces drop column bisque_fired_at;

alter table pieces add column firing_type text not null default 'bisque'
  check (firing_type in ('bisque', 'additional_glaze'));
