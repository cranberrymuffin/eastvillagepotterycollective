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

const PIECE_DETAILS = ["title", "description", "length_in", "width_in", "height_in"];

export const TABLES = {
  profiles: {
    columns: [
      "id", "full_name", "email", "tier", "payment_method", "payment_handle",
      "pronouns", "bio", "payment_verified", "is_admin", "created_at",
    ],
    booleans: ["payment_verified", "is_admin"],
    read: ownOrAdmin("id"),
    update: {
      columns: () => ["full_name", "pronouns", "bio", "tier", "payment_method", "payment_handle"],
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

  pieces: {
    columns: [
      "id", "piece_number", "user_id", "title", "description", "length_in", "width_in",
      "height_in", "photo_paths", "status", "submitted_at", "bisque_fired_at",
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
        return { ...values, user_id: me.id, status: "submitted", photo_paths: JSON.stringify(paths) };
      },
    },
    // Members fix details of their own unfired pieces; the studio also moves
    // pieces through the kiln stages.
    update: {
      columns: (me) => (me.isAdmin ? [...PIECE_DETAILS, "status"] : PIECE_DETAILS),
      allow: (row, me) => me.isAdmin || (row.user_id === me.id && row.status === "submitted"),
    },
    remove: { allow: (row, me) => row.user_id === me.id && row.status === "submitted" },
  },

  posts: {
    columns: ["id", "author_id", "body", "created_at", "updated_at"],
    read: everyone,
    insert: { columns: ["body"], prepare: (values, me) => ({ ...values, author_id: me.id }) },
    update: { columns: () => ["body"], allow: (row, me) => row.author_id === me.id },
    remove: { allow: (row, me) => row.author_id === me.id || me.isAdmin },
  },

  comments: {
    columns: ["id", "post_id", "author_id", "body", "created_at"],
    read: everyone,
    insert: { columns: ["post_id", "body"], prepare: (values, me) => ({ ...values, author_id: me.id }) },
    remove: { allow: (row, me) => row.author_id === me.id || me.isAdmin },
  },

  post_likes: {
    columns: ["post_id", "user_id", "created_at"],
    noId: true,
    read: everyone,
    insert: { columns: ["post_id"], prepare: (values, me) => ({ ...values, user_id: me.id }) },
    remove: { allow: (row, me) => row.user_id === me.id },
  },

  // is_studio_event is set by a trigger from the creator's admin flag.
  events: {
    columns: [
      "id", "created_by", "title", "description", "starts_at", "ends_at",
      "is_studio_event", "created_at",
    ],
    booleans: ["is_studio_event"],
    read: everyone,
    insert: {
      columns: ["title", "description", "starts_at", "ends_at", "is_studio_event"],
      prepare: (values, me) => {
        const { is_studio_event: _ignored, ...rest } = values;
        return { ...rest, created_by: me.id };
      },
    },
    update: {
      columns: () => ["title", "description", "starts_at", "ends_at", "is_studio_event"],
      allow: (row, me) => row.created_by === me.id || me.isAdmin,
      clean: ({ is_studio_event: _ignored, ...rest }) => rest,
    },
    remove: { allow: (row, me) => row.created_by === me.id || me.isAdmin },
  },

  event_rsvps: {
    columns: ["event_id", "user_id", "created_at"],
    noId: true,
    read: everyone,
    insert: { columns: ["event_id"], prepare: (values, me) => ({ ...values, user_id: me.id }) },
    remove: { allow: (row, me) => row.user_id === me.id },
  },

  membership_periods: {
    columns: ["id", "user_id", "tier", "starts_on", "ends_on", "created_at"],
    read: ownOrAdmin("user_id"),
    insert: {
      columns: ["user_id", "tier", "starts_on", "ends_on"],
      prepare: (values, me) => (requireAdmin(me), values),
    },
    update: { columns: () => ["tier", "starts_on", "ends_on"], allow: (_row, me) => me.isAdmin },
    remove: { allow: (_row, me) => me.isAdmin },
  },

  member_registrations: {
    columns: ["email", "full_name", "tier", "starts_on", "registered_at"],
    noId: true,
    read: adminOnly,
    insert: {
      columns: ["email", "full_name", "tier", "starts_on"],
      prepare: (values, me) => (requireAdmin(me), values),
    },
    remove: { allow: (_row, me) => me.isAdmin },
  },
};
