// Who can read and change what: the old Supabase row-level security and
// column grants, one entry per table the pages query. `me` is the signed-in
// member: { id, isAdmin }.
//
// read(me)          -> SQL condition (+ params) limiting which rows are visible
// insert.columns    -> what the page may send; everything else is set here
// insert.prepare    -> fills in server-set values, or throws a PolicyError
// update.columns(me)-> what the page may change
// update.check(values, rows) -> refuses bad values for the rows, or tidies them
// update.allow(row) -> whether this member may change this row
// remove.allow(row) -> whether this member may delete this row
// Rows a member may not change are skipped, as row-level security did.

import { FIRING_TYPES, MIN_HEIGHT_IN } from "../members/studio.js";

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

const checkHeight = (height) => {
  if (typeof height !== "number" || height < MIN_HEIGHT_IN) {
    throw new PolicyError(`Pieces must be at least ${MIN_HEIGHT_IN} inches tall`, "piece_too_short", 400);
  }
};

// Firing prices, in dollars per cubic inch. The cap catches typos.
const MAX_RATE = 10;
const RATE_KEYS = Object.keys(FIRING_TYPES).map((type) => `rate_${type}`);
const cleanRate = (value) => {
  const rate = Math.round(Number(value) * 10000) / 10000;
  if (!(rate > 0 && rate <= MAX_RATE)) {
    throw new PolicyError(`Prices must be more than $0 and at most $${MAX_RATE} per cubic inch`, "22023", 400);
  }
  return String(rate);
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
      "height_in", "firing_type", "rate", "submitted_at", "edited_at",
    ],
    read: ownOrAdmin("user_id"),
    insert: {
      columns: PIECE_DETAILS,
      prepare: (values, me) => {
        if (me.isAdmin) throw new PolicyError("The studio account can't log pieces");
        checkHeight(values.height_in);
        return { ...values, user_id: me.id };
      },
    },
    update: {
      columns: () => PIECE_DETAILS,
      // Entries from before the minimum can keep their height.
      check: (values, rows) => {
        if ("height_in" in values && rows.some((row) => row.height_in !== values.height_in)) {
          checkHeight(values.height_in);
        }
        return values;
      },
      allow: (row, me) => row.user_id === me.id,
    },
    remove: { allow: (row, me) => row.user_id === me.id },
  },

  // Studio settings (the Zelle ID on bills, firing prices). Only the studio
  // reads or changes them here; everyone gets the prices from
  // /api/firing-rates. Rows are created by migrations.
  settings: {
    columns: ["key", "value"],
    noId: true,
    read: adminOnly,
    update: {
      columns: () => ["value"],
      check: (values, rows) =>
        rows.some((row) => RATE_KEYS.includes(row.key)) ? { ...values, value: cleanRate(values.value) } : values,
      allow: (_row, me) => me.isAdmin,
    },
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
