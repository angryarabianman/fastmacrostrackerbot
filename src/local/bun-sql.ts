import { Database, type SQLQueryBindings } from "bun:sqlite";
import type { Sql } from "../bot/sql";

export function bunSql(db: Database): Sql {
  const args = (params: unknown[]) => params as SQLQueryBindings[];
  return {
    async all<T>(sql: string, ...params: unknown[]) {
      return db.query(sql).all(...args(params)) as T[];
    },
    async first<T>(sql: string, ...params: unknown[]) {
      return (db.query(sql).get(...args(params)) as T | null) ?? null;
    },
    async run(sql: string, ...params: unknown[]) {
      const r = db.query(sql).run(...args(params));
      return { changes: r.changes, lastId: Number(r.lastInsertRowid) };
    },
    async exec(script: string) {
      db.exec(script);
    },
  };
}
