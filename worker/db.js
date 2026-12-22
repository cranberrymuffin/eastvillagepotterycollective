// Runs the pages' table queries (sent by members/db.js) against D1, applying
// the access rules in policies.js.
import { TABLES, PolicyError } from "./policies.js";

const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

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
  const statements = rows.flatMap((row) => {
    const keys = Object.keys(row);
    const placeholders = keys.map(() => "?");
    const steps = [];
    // Piece numbers come from a counter that only goes up, so a number is
    // never reused after an entry is removed. The batch runs as one
    // transaction, so the bump and the insert can't be split.
    if (name === "pieces") {
      steps.push(env.DB.prepare("update counters set value = value + 1 where name = 'piece_number'"));
      keys.push("piece_number");
      placeholders.push("(select value from counters where name = 'piece_number')");
    }
    steps.push(
      env.DB.prepare(
        `insert into ${name} (${keys.join(", ")}) values (${placeholders.join(", ")}) returning ${returning}`,
      ).bind(...Object.values(row)),
    );
    return steps;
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
  const wanted = pickAllowed(query.values ?? {}, table.update.columns(me));
  const rows = await targetRows(env, me, name, table, query, table.update.allow);
  if (!rows.length || !Object.keys(wanted).length) return rows.map((row) => shape(table, row));
  const values = table.update.check?.(wanted, rows) ?? wanted;

  const ids = rows.map((row) => row.__rowid);
  const statements = [
    env.DB.prepare(
      `update ${name} set ${Object.keys(values).map((k) => `${k} = ?`).join(", ")}
       where rowid in (${ids.map(() => "?").join(", ")})`,
    ).bind(...Object.values(values), ...ids),
  ];
  statements.push(
    env.DB.prepare(
      `select ${table.columns.join(", ")} from ${name} where rowid in (${ids.map(() => "?").join(", ")})`,
    ).bind(...ids),
  );
  const results = await env.DB.batch(statements);
  return results.at(-1).results.map((row) => shape(table, row));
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
