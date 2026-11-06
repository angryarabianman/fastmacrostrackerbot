import type { Database } from "bun:sqlite";

/**
 * The bot's database keeps its own copy of the foods (like D1 will). When data/foods.sqlite was rebuilt — another
 * build time in food_meta — the copy is replaced and the shared alias cache cleared, since it points at the old
 * choices. User data (meals, products) is untouched: meals keep their own per-100 g values.
 * Returns true when the foods were replaced.
 */
export function refreshFoods(db: Database, foodsPath: string): boolean {
  db.run("ATTACH DATABASE ? AS src", [foodsPath]);
  try {
    const builtAt = (schema: string) => {
      const has = db.query(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = 'food_meta'`).get();
      return has ? ((db.query(`SELECT built_at FROM ${schema}.food_meta`).get() as { built_at: string } | null)?.built_at ?? null) : null;
    };
    const fresh = builtAt("src");
    if (!fresh || fresh === builtAt("main")) return false;
    const ddl = db
      .query("SELECT name, sql FROM src.sqlite_master WHERE name IN ('foods', 'foods_fts', 'food_meta') AND sql IS NOT NULL")
      .all() as { name: string; sql: string }[];
    const order = ["foods", "food_meta", "foods_fts"];
    ddl.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    db.transaction(() => {
      db.exec("DROP TABLE IF EXISTS main.foods_fts; DROP TABLE IF EXISTS main.food_meta; DROP TABLE IF EXISTS main.foods;");
      for (const t of ddl) db.exec(t.sql);
      db.exec(`
        INSERT INTO main.foods SELECT * FROM src.foods;
        INSERT INTO main.food_meta SELECT * FROM src.food_meta;
        INSERT INTO main.foods_fts(rowid, name) SELECT rowid, name FROM main.foods;
      `);
      const hasAliases = db.query("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'aliases'").get();
      if (hasAliases) db.exec("DELETE FROM main.aliases");
    })();
    return true;
  } finally {
    db.run("DETACH DATABASE src");
  }
}
