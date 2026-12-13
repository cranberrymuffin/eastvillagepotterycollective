// Who can read and change what: the old Supabase row-level security and
// column grants, one entry per table the pages query. `me` is the signed-in
// member: { id, isAdmin }.
//
// read(me)          -> SQL condition (+ params) limiting which rows are visible
// insert.columns    -> what the page may send; everything else is set here
// insert.prepare    -> fills in server-set values, or throws a PolicyError
// update.columns(me)-> what the page may change
// update.allow(row) -> whether this member may change this row
// remove.allow(row) -> whether this member may delete this row
// Rows a member may not change are skipped, as row-level security did.

export class PolicyError extends Error {
  constructor(message, code = "42501", status = 403) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const everyone = () => ({ sql: "1", params: [] });
const ownOrAdmin = (column) => (me) =>
  me.isAdmin ? everyone() : { sql: `${column} = ?`, params: [me.id] };
const adminOnly = (me) => (me.isAdmin ? everyone() : { sql: "0", params: [] });
const requireAdmin = (me) => {
  if (!me.isAdmin) throw new PolicyError("Only the studio can do that");
};

const PIECE_DETAILS = ["title", "description", "length_in", "width_in", "height_in", "firing_type"];

export const TABLES = {
  profiles: {
    columns: [
      "id", "full_name", "email", "pronouns", "is_admin", "created_at",
    ],
    booleans: ["is_admin"],
    read: ownOrAdmin("id"),
    update: {
      columns: () => ["full_name", "pronouns"],
      allow: (row, me) => row.id === me.id,
    },
  },

  // Other members' names, not emails or payment details.
  member_names: {
    source: "profiles",
    columns: ["id", "full_name", "pronouns", "is_admin"],
    booleans: ["is_admin"],
    read: everyone,
  },

  // Each member's firing log. Members log, fix and remove their own
  // entries; the studio reads everyone's.
  pieces: {
    columns: [
      "id", "piece_number", "user_id", "title", "description", "length_in", "width_in",
      "height_in", "photo_paths", "firing_type", "submitted_at", "edited_at",
    ],
    json: ["photo_paths"],
    read: ownOrAdmin("user_id"),
    insert: {
      columns: ["id", ...PIECE_DETAILS, "photo_paths"],
      prepare: (values, me) => {
        if (me.isAdmin) throw new PolicyError("The studio account can't log pieces");
        const paths = values.photo_paths ?? [];
        if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string" || !p.startsWith(`${me.id}/`))) {
          throw new PolicyError("Photos must be your own uploads");
        }
        return { ...values, user_id: me.id, photo_paths: JSON.stringify(paths) };
      },
    },
    update: {
      columns: () => PIECE_DETAILS,
      allow: (row, me) => row.user_id === me.id,
    },
    remove: { allow: (row, me) => row.user_id === me.id },
  },

  // Studio settings (the Zelle ID on bills). Only the studio reads or
  // changes them; rows are created by migrations.
  settings: {
    columns: ["key", "value"],
    noId: true,
    read: adminOnly,
    update: { columns: () => ["value"], allow: (_row, me) => me.isAdmin },
  },

  // Bills already emailed, written by the Worker's billing job.
  monthly_bills: {
    columns: ["user_id", "month", "firing_count", "total_cents", "sent_at"],
    noId: true,
    read: ownOrAdmin("user_id"),
  },

  member_registrations: {
    columns: ["email", "full_name", "registered_at"],
    noId: true,
    read: adminOnly,
    insert: {
      columns: ["email", "full_name"],
      prepare: (values, me) => (requireAdmin(me), values),
    },
    remove: { allow: (_row, me) => me.isAdmin },
  },
};
