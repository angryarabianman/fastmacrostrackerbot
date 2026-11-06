import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type AliasStore, type FoodRepo, ftsExpression, queryTokens, rerank } from "../core/food-repo";
import type { Food } from "../core/types";

const DEFAULT_DB = join(import.meta.dir, "..", "..", "data", "foods.sqlite");

export function sqliteFoodRepo(path = DEFAULT_DB): FoodRepo {
  const db = new Database(path, { readonly: true });
  const searchStmt = db.prepare(
    `SELECT f.id, f.source, f.name, f.name_fr, f.kcal, f.protein, f.fat, f.carbs, f.fiber
     FROM foods_fts JOIN foods f ON f.rowid = foods_fts.rowid
     WHERE foods_fts MATCH ? ORDER BY bm25(foods_fts) LIMIT 300`,
  );
  const getStmt = db.prepare("SELECT id, source, name, name_fr, kcal, protein, fat, carbs, fiber FROM foods WHERE id = ?");
  return {
    async search(query, limit) {
      const tokens = queryTokens(query);
      if (!tokens.length) return [];
      return rerank(tokens, searchStmt.all(ftsExpression(tokens)) as Food[]).slice(0, limit);
    },
    async get(id) {
      return (getStmt.get(id) as Food | null) ?? null;
    },
  };
}

export function memoryAliasStore(): AliasStore {
  const m = new Map<string, string>();
  return {
    async get(k) { return m.get(k) ?? null; },
    async put(k, v) { m.set(k, v); },
  };
}
