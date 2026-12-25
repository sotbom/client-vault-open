// A stand-in for D1 and R2 on Node's own SQLite, so the tests run the real SQL.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../../migrations/', import.meta.url);
class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { if (args.length > 100) throw new Error('too many parameters'); for (const a of args) if (a === undefined) throw new Error('D1 refuses undefined'); return new Stmt(this.db, this.sql, args); }
  // D1 numbers parameters as ?1, ?2 and so on
  named() { return Object.fromEntries(this.args.map((a, i) => ['?' + (i + 1), a])); }
  go() {
    const st = this.db.prepare(this.sql), a = this.args.length ? [this.named()] : [];
    if (/^\s*SELECT|RETURNING/i.test(this.sql)) return { results: st.all(...a).map((r) => ({ ...r })), meta: { changes: 0 } };
    return { results: [], meta: { changes: Number(st.run(...a).changes) } };
  }
  async first() { return this.go().results[0] ?? null; }
  async all() { return this.go(); }
  async run() { return this.go(); }
}
export const d1 = (db) => ({
  prepare: (sql) => new Stmt(db, sql),
  batch: async (list) => { db.exec('BEGIN'); try { const r = list.map((s) => s.go()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
});
export function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const files = new Map();
  const DB = d1(db);
  const VAULT = {
    put: async (k, v) => { files.set(k, new Uint8Array(v)); },
    get: async (k) => (files.has(k) ? { body: files.get(k), size: files.get(k).length } : null),
    delete: async (k) => { for (const x of [].concat(k)) files.delete(x); },
    list: async ({ prefix, limit }) => { const all = [...files.keys()].filter((k) => k.startsWith(prefix)); return { objects: all.slice(0, limit).map((key) => ({ key })), truncated: all.length > limit }; },
  };
  return { DB, VAULT, FILES: { get: async () => null, head: async () => null }, db, files };
}
