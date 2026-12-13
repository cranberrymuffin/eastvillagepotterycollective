// Runs the pages' table queries (sent by members/db.js) against D1, applying
// the access rules in policies.js.
import { TABLES, PolicyError } from "./policies.js";

const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

export const nyToday = (offsetDays = 0) => {
  const date = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date);
};

export const dayBefore = (isoDate) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

const bad = (message) => new PolicyError(message, "PGRST100", 400);

const toSql = (value) => (typeof value === "boolean" ? (value ? 1 : 0) : value);

const tableFor = (name) => {
  const table = TABLES[name];
  if (!table) throw bad(`Unknown table ${name}`);
  return table;
};

const checkColumn = (table, column) => {
  if (!table.columns.includes(column)) throw bad(`Unknown column ${column}`);
  return column;
};

const selectColumns = (table, columns) => {
  if (!columns || columns.trim() === "*") return table.columns;
  return columns.split(",").map((c) => checkColumn(table, c.trim()));
};

// WHERE clause from the page's filters plus the table's read rule.
const whereClause = (table, me, filters = []) => {
  const read = table.read(me);
  const parts = [`(${read.sql})`];
  const params = [...read.params];
  for (const [column, op, value] of filters) {
    checkColumn(table, column);
    if (op === "in") {
      if (!Array.isArray(value)) throw bad("in() needs a list");
      if (!value.length) {
        parts.push("0");
        continue;
      }
      parts.push(`${column} in (${value.map(() => "?").join(", ")})`);
      params.push(...value.map(toSql));
    } else if (op === "is") {
      if (value !== null) throw bad("is() only supports null");
      parts.push(`${column} is null`);
    } else if (OPS[op]) {
      parts.push(`${column} ${OPS[op]} ?`);
      params.push(toSql(value));
    } else {
      throw bad(`Unsupported filter ${op}`);
    }
  }
  return { sql: parts.join(" and "), params };
};

const shape = (table, row) => {
  const out = { ...row };
  delete out.__rowid;
  for (const column of table.booleans ?? []) if (column in out) out[column] = Boolean(out[column]);
  for (const column of table.json ?? []) if (column in out) out[column] = JSON.parse(out[column] ?? "[]");
  return out;
};

const pickAllowed = (values, allowed) => {
  for (const key of Object.keys(values)) {
    if (!allowed.includes(key)) throw new PolicyError(`You can't set ${key}`);
  }
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, toSql(v)]));
};

async function select(env, me, name, table, query) {
  const columns = selectColumns(table, query.columns);
  const where = whereClause(table, me, query.filters);
  let sql = `select ${columns.join(", ")} from ${table.source ?? name} where ${where.sql}`;
  if (query.order?.length) {
    sql += ` order by ${query.order
      .map(([column, ascending]) => `${checkColumn(table, column)} ${ascending ? "asc" : "desc"}`)
      .join(", ")}`;
  }
  if (query.limit != null) sql += ` limit ${Math.max(0, Number.parseInt(query.limit, 10) || 0)}`;
  const { results } = await env.DB.prepare(sql).bind(...where.params).all();
  return results.map((row) => shape(table, row));
}

async function insert(env, me, name, table, query) {
  if (!table.insert) throw new PolicyError(`You can't add to ${name}`);
  const rows = (Array.isArray(query.values) ? query.values : [query.values]).map((values) => {
    const row = table.insert.prepare(pickAllowed(values ?? {}, table.insert.columns), me);
    if (!table.noId && row.id == null) row.id = crypto.randomUUID();
    return row;
  });
  const returning = table.columns.join(", ");
  const statements = rows.map((row) => {
    const keys = Object.keys(row);
    const placeholders = keys.map(() => "?");
    if (name === "pieces") {
      keys.push("piece_number");
      placeholders.push("(select coalesce(max(piece_number), 0) + 1 from pieces)");
    }
    return env.DB.prepare(
      `insert into ${name} (${keys.join(", ")}) values (${placeholders.join(", ")}) returning ${returning}`,
    ).bind(...Object.values(row));
  });
  const results = await env.DB.batch(statements);
  return results.flatMap((r) => r.results).map((row) => shape(table, row));
}

// Rows the page's filters match that this member may change.
async function targetRows(env, me, name, table, query, allow) {
  const where = whereClause(table, me, query.filters);
  const { results } = await env.DB.prepare(
    `select rowid as __rowid, * from ${name} where ${where.sql}`,
  )
    .bind(...where.params)
    .all();
  return results.filter((row) => allow(row, me));
}

async function update(env, me, name, table, query) {
  if (!table.update) throw new PolicyError(`You can't change ${name}`);
  let values = pickAllowed(query.values ?? {}, table.update.columns(me));
  if (table.update.clean) values = table.update.clean(values);
  const rows = await targetRows(env, me, name, table, query, table.update.allow);
  if (!rows.length || !Object.keys(values).length) return rows.map((row) => shape(table, row));

  const ids = rows.map((row) => row.__rowid);
  const statements = [
    env.DB.prepare(
      `update ${name} set ${Object.keys(values).map((k) => `${k} = ?`).join(", ")}
       where rowid in (${ids.map(() => "?").join(", ")})`,
    ).bind(...Object.values(values), ...ids),
  ];
  if (name === "profiles" && "tier" in values) {
    for (const row of rows) statements.push(...tierChange(env, row, values.tier));
  }
  statements.push(
    env.DB.prepare(
      `select ${table.columns.join(", ")} from ${name} where rowid in (${ids.map(() => "?").join(", ")})`,
    ).bind(...ids),
  );
  const results = await env.DB.batch(statements);
  return results.at(-1).results.map((row) => shape(table, row));
}

// A member picking a new tier on My account ends the current period
// yesterday and starts the new one today (New York dates). Changing again the
// same day replaces today's. Studio accounts have no tier history.
function tierChange(env, profile, tier) {
  if (profile.is_admin || profile.tier === tier) return [];
  const today = nyToday();
  const stmts = [
    env.DB.prepare(
      "delete from membership_periods where user_id = ? and ends_on is null and starts_on >= ?",
    ).bind(profile.id, today),
    env.DB.prepare(
      "update membership_periods set ends_on = ? where user_id = ? and ends_on is null",
    ).bind(dayBefore(today), profile.id),
  ];
  if (tier) {
    stmts.push(
      env.DB.prepare(
        "insert into membership_periods (id, user_id, tier, starts_on) values (?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), profile.id, tier, today),
    );
  }
  return stmts;
}

async function remove(env, me, name, table, query) {
  if (!table.remove) throw new PolicyError(`You can't remove from ${name}`);
  const rows = await targetRows(env, me, name, table, query, table.remove.allow);
  if (rows.length) {
    const ids = rows.map((row) => row.__rowid);
    await env.DB.prepare(`delete from ${name} where rowid in (${ids.map(() => "?").join(", ")})`)
      .bind(...ids)
      .run();
  }
  return rows.map((row) => shape(table, row));
}

export async function runQuery(env, me, query) {
  const table = tableFor(query.table);
  if (table.source && query.action !== "select") throw new PolicyError(`${query.table} is read only`);
  const actions = { select, insert, update, delete: remove };
  const action = actions[query.action];
  if (!action) throw bad(`Unknown action ${query.action}`);
  return action(env, me, query.table, table, query);
}

// Studio membership actions (were Postgres functions). Each runs as one batch,
// so the history is never left half-changed.
export const RPCS = {
  async start_membership_tier(env, me, { member, new_tier, starting }) {
    if (!me.isAdmin) throw new PolicyError("Only the studio can change memberships");
    if (!starting) throw new PolicyError("Choose a start date", "22023", 400);
    const open = await env.DB.prepare(
      "select id, starts_on from membership_periods where user_id = ? and ends_on is null",
    )
      .bind(member)
      .first();
    if (open && open.starts_on > starting) {
      throw new PolicyError(
        `The new tier must start after the current one started (${open.starts_on})`,
        "22023",
        400,
      );
    }
    if (open && open.starts_on === starting) {
      await env.DB.prepare("update membership_periods set tier = ? where id = ?")
        .bind(new_tier, open.id)
        .run();
      return null;
    }
    const statements = [];
    if (open) {
      statements.push(
        env.DB.prepare("update membership_periods set ends_on = ? where id = ?").bind(
          dayBefore(starting),
          open.id,
        ),
      );
    }
    statements.push(
      env.DB.prepare(
        "insert into membership_periods (id, user_id, tier, starts_on) values (?, ?, ?, ?)",
      ).bind(crypto.randomUUID(), member, new_tier, starting),
    );
    await env.DB.batch(statements);
    return null;
  },

  async end_membership(env, me, { member, last_day }) {
    if (!me.isAdmin) throw new PolicyError("Only the studio can change memberships");
    if (!last_day) throw new PolicyError("Choose the last day", "22023", 400);
    const { meta } = await env.DB.prepare(
      "update membership_periods set ends_on = ? where user_id = ? and ends_on is null",
    )
      .bind(last_day, member)
      .run();
    if (!meta.changes) throw new PolicyError("This member has no active membership", "22023", 400);
    return null;
  },
};
