// better-sqlite3 compatible facade over bun:sqlite.
// Dopame OS runs backends on Bun, which cannot load better-sqlite3's V8 addon.
// Covers the surface TREK, Kysely's SqliteDialect and MikroORM's SqliteConnection use.
import { Database as BunDatabase } from 'bun:sqlite';
import { existsSync } from 'node:fs';

export class SqliteError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SqliteError';
    this.code = code;
  }
}

const toBuffer = (v) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v);

function fixRow(row) {
  if (row == null || typeof row !== 'object') return toBuffer(row);
  if (Array.isArray(row)) {
    for (let i = 0; i < row.length; i++) row[i] = toBuffer(row[i]);
    return row;
  }
  for (const k in row) {
    const v = row[k];
    if (v instanceof Uint8Array) row[k] = toBuffer(v);
  }
  return row;
}

// better-sqlite3: stmt.run(a, b), stmt.run([a, b]), stmt.run({ name }), stmt.run([a], { name }).
// bun:sqlite (strict mode): stmt.run(a, b) or stmt.run({ name }); an array is not spread for us.
function normalizeArgs(args) {
  const out = [];
  let named;
  for (const a of args) {
    if (Array.isArray(a)) out.push(...a);
    else if (a !== null && typeof a === 'object' && !(a instanceof Uint8Array) && !(a instanceof Date)) named = { ...(named || {}), ...a };
    else out.push(a);
  }
  const fix = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v instanceof Date ? v.toISOString() : v);
  if (named) {
    for (const k in named) named[k] = fix(named[k]);
    if (out.length === 0) return [named];
    // Mixed positional + named: bun cannot do both; put positional ones under ?NNN keys.
    out.forEach((v, i) => (named[String(i + 1)] = fix(v)));
    return [named];
  }
  return out.map(fix);
}

function wrapError(e) {
  if (e && e.name === 'SQLiteError') {
    const err = new SqliteError(e.message, e.code || 'SQLITE_ERROR');
    err.errno = e.errno;
    err.stack = e.stack;
    return err;
  }
  return e;
}

class Statement {
  #stmt;
  #db;
  #bound = null;
  #pluck = false;
  #raw = false;
  #expand = false;
  constructor(db, stmt, source) {
    this.#db = db;
    this.#stmt = stmt;
    this.source = source;
    this.database = db;
  }
  get reader() {
    return this.#stmt.columnNames.length > 0;
  }
  get readonly() {
    return !/^\s*(insert|update|delete|replace|create|drop|alter|pragma\s+\w+\s*=|vacuum|reindex|attach|detach|begin|commit|rollback|savepoint|release)/i.test(this.source);
  }
  get busy() {
    return false;
  }
  #args(args) {
    if (this.#bound) {
      if (args.length) throw new TypeError('This statement already has bound parameters');
      return this.#bound;
    }
    return normalizeArgs(args);
  }
  #shape(rowsAsArrays, rowsAsObjects) {
    if (this.#pluck) return rowsAsArrays().map((r) => toBuffer(r[0]));
    if (this.#raw) return rowsAsArrays().map(fixRow);
    return rowsAsObjects().map(fixRow);
  }
  run(...args) {
    try {
      const r = this.#stmt.run(...this.#args(args));
      return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
    } catch (e) {
      throw wrapError(e);
    }
  }
  all(...args) {
    const a = this.#args(args);
    try {
      return this.#shape(
        () => this.#stmt.values(...a),
        () => this.#stmt.all(...a),
      );
    } catch (e) {
      throw wrapError(e);
    }
  }
  get(...args) {
    const a = this.#args(args);
    try {
      if (this.#pluck || this.#raw) {
        const rows = this.#stmt.values(...a);
        if (!rows.length) return undefined;
        return this.#pluck ? toBuffer(rows[0][0]) : fixRow(rows[0]);
      }
      const row = this.#stmt.get(...a);
      return row == null ? undefined : fixRow(row);
    } catch (e) {
      throw wrapError(e);
    }
  }
  *iterate(...args) {
    // bun:sqlite's iterate yields objects; for pluck/raw fall back to all().
    if (this.#pluck || this.#raw) {
      yield* this.all(...args);
      return;
    }
    const a = this.#args(args);
    try {
      for (const row of this.#stmt.iterate(...a)) yield fixRow(row);
    } catch (e) {
      throw wrapError(e);
    }
  }
  pluck(on = true) {
    this.#pluck = on;
    if (on) this.#raw = false;
    return this;
  }
  raw(on = true) {
    this.#raw = on;
    if (on) this.#pluck = false;
    return this;
  }
  expand(on = true) {
    this.#expand = on;
    return this;
  }
  safeIntegers() {
    return this;
  }
  bind(...args) {
    this.#bound = normalizeArgs(args);
    return this;
  }
  columns() {
    const types = this.#stmt.declaredTypes || [];
    return this.#stmt.columnNames.map((name, i) => ({ name, column: name, table: null, database: 'main', type: types[i] ?? null }));
  }
}

export default class Database {
  #db;
  #open = true;
  constructor(filename = ':memory:', options = {}) {
    const opts = options || {};
    if (Buffer.isBuffer(filename) || filename instanceof Uint8Array) {
      this.#db = BunDatabase.deserialize(filename, { strict: true });
      this.name = ':memory:';
      this.memory = true;
    } else {
      const name = filename === '' ? ':memory:' : String(filename);
      if (opts.fileMustExist && name !== ':memory:' && !existsSync(name)) {
        throw new SqliteError(`unable to open database file`, 'SQLITE_CANTOPEN');
      }
      this.#db = new BunDatabase(name, { readonly: !!opts.readonly, create: !opts.readonly, strict: true });
      this.name = name;
      this.memory = name === ':memory:';
    }
    this.readonly = !!opts.readonly;
    if (opts.timeout !== undefined) this.#db.exec(`PRAGMA busy_timeout = ${Number(opts.timeout) | 0}`);
    else this.#db.exec('PRAGMA busy_timeout = 5000');
  }
  get open() {
    return this.#open;
  }
  get inTransaction() {
    return this.#db.inTransaction;
  }
  prepare(source) {
    try {
      return new Statement(this, this.#db.prepare(source), source);
    } catch (e) {
      throw wrapError(e);
    }
  }
  exec(source) {
    try {
      this.#db.exec(source);
    } catch (e) {
      throw wrapError(e);
    }
    return this;
  }
  pragma(source, options = {}) {
    const stmt = this.#db.prepare(`PRAGMA ${source}`);
    const rows = stmt.columnNames.length ? stmt.all() : (stmt.run(), []);
    if (options.simple) {
      const first = rows[0];
      return first ? first[Object.keys(first)[0]] : undefined;
    }
    return rows;
  }
  transaction(fn) {
    return this.#db.transaction(fn);
  }
  function(name, options, fn) {
    throw new SqliteError(`custom SQL functions are not supported on bun:sqlite (${name})`, 'SQLITE_MISUSE');
  }
  aggregate(name) {
    throw new SqliteError(`custom SQL aggregates are not supported on bun:sqlite (${name})`, 'SQLITE_MISUSE');
  }
  loadExtension(path) {
    this.#db.loadExtension(path);
    return this;
  }
  serialize() {
    return Buffer.from(this.#db.serialize());
  }
  async backup(destination) {
    const escaped = String(destination).replace(/'/g, "''");
    this.#db.exec(`VACUUM INTO '${escaped}'`);
    return { totalPages: 0, remainingPages: 0 };
  }
  defaultSafeIntegers() {
    return this;
  }
  unsafeMode() {
    return this;
  }
  close() {
    if (this.#open) {
      this.#db.close(false);
      this.#open = false;
    }
    return this;
  }
}

Database.SqliteError = SqliteError;
