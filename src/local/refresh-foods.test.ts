// The bot's copy of the foods follows a rebuilt data/foods.sqlite; user data stays.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../bot/sql";
import { bunSql } from "./bun-sql";
import { refreshFoods } from "./refresh-foods";

const FOODS = join(import.meta.dir, "..", "..", "data", "foods.sqlite");

test("an old copy of the foods is replaced, the alias cache cleared, meals kept; a current one is left alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kbju-refresh-"));
  const path = join(dir, "bot.sqlite");
  copyFileSync(FOODS, path);
  const db = new Database(path);
  await migrate(bunSql(db));
  // pretend it is a copy of an older build without CoFID
  db.exec("DELETE FROM foods WHERE source = 'cofid'; DROP TABLE food_meta;");
  db.run("INSERT INTO aliases (key, food_id) VALUES ('cream cheese|unknown', 'usda:1')");
  db.run("INSERT INTO users (id, status, created_at) VALUES (7, 'active', 0)");

  expect(refreshFoods(db, FOODS)).toBe(true);
  expect((db.query("SELECT count(*) AS n FROM foods WHERE source = 'cofid'").get() as { n: number }).n).toBeGreaterThan(2000);
  expect((db.query("SELECT count(*) AS n FROM aliases").get() as { n: number }).n).toBe(0);
  expect((db.query("SELECT count(*) AS n FROM users").get() as { n: number }).n).toBe(1);
  const hit = db.query("SELECT f.name FROM foods_fts JOIN foods f ON f.rowid = foods_fts.rowid WHERE foods_fts MATCH 'mince' LIMIT 1").get();
  expect(hit).not.toBeNull();

  expect(refreshFoods(db, FOODS)).toBe(false);
});
