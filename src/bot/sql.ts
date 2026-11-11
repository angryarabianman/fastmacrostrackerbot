/** The smallest SQL surface both bun:sqlite (local) and Cloudflare D1 (prod) can provide. */
export interface Sql {
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  first<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  run(sql: string, ...params: unknown[]): Promise<{ changes: number; lastId: number }>;
  exec(script: string): Promise<void>;
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,                -- Telegram user id
  username TEXT,
  first_name TEXT,
  lang TEXT NOT NULL DEFAULT 'ru',
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | banned
  created_at INTEGER NOT NULL,
  tz TEXT NOT NULL DEFAULT 'Europe/Athens',
  profile TEXT,                          -- JSON Profile; null until onboarding is done
  onboarding TEXT,                       -- JSON {step, draft} while the profile is being filled
  meal_ui TEXT,                          -- text | widget; null keeps text until an explicit choice
  meal_ui_offer_at INTEGER,               -- first offer attempt; never repeat it after restart
  pending_edit_meal INTEGER              -- meal picked with the "Edit" button, applies to the next message
);
CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  items TEXT NOT NULL,                   -- JSON MealItem[]
  kcal REAL NOT NULL, protein REAL NOT NULL, fat REAL NOT NULL, carbs REAL NOT NULL, fiber REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS meals_user_day ON meals(user_id, day);
-- "info" answers that can still be logged with a button
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  items TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weights (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  kg REAL NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS usage (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
-- timestamps of recent model calls, for the per-minute limit
CREATE TABLE IF NOT EXISTS recent_calls (user_id INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS recent_calls_user ON recent_calls(user_id, ts);
-- name_en|state → food id, shared by all users
CREATE TABLE IF NOT EXISTS aliases (key TEXT PRIMARY KEY, food_id TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0);
-- a user's own products and dishes; never shared with other users
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                    -- food | recipe
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,               -- lowercased name: saving the same name again updates the product
  name_en TEXT NOT NULL,
  per100 TEXT,                           -- JSON Nutrients; null = only weights were given
  base_per100 TEXT,                      -- JSON Nutrients of the closest generic food
  state TEXT NOT NULL,                   -- dry | raw | as_is: what the label values describe
  units TEXT NOT NULL,                   -- JSON Unit[]
  per_unit TEXT,                         -- JSON UnitNutrition; null means values per 100 g
  recipe TEXT,                           -- JSON Ingredient[] for dishes
  total_grams REAL,
  estimated INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER NOT NULL,
  UNIQUE (user_id, name_norm)
);
-- values from "Изменить" waiting for "Запомнить как мой" / "Только сейчас"
-- what users do, for the admin's /stats: commands, buttons, how messages were understood, problems.
-- Message text is kept only for problems, so the admin can see what went wrong. Pruned after 60 days.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,                    -- cmd | btn | msg | problem
  name TEXT NOT NULL,                    -- "/today", "meal:del", an intent, or a problem such as "not_understood"
  text TEXT
);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TABLE IF NOT EXISTS product_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
`;

/** Columns added after the first release. ADD COLUMN fails if it exists, so each runs on its own. */
const ADDED_COLUMNS = [
  "ALTER TABLE products ADD COLUMN per_unit TEXT",
  "ALTER TABLE users ADD COLUMN target TEXT",          // JSON Range set by the user; null = calculated
  "ALTER TABLE users ADD COLUMN pending_input TEXT",   // JSON: what the next text message answers
  "ALTER TABLE users ADD COLUMN theme TEXT",           // light | dark: the /week picture; null = light
  "ALTER TABLE users ADD COLUMN pending_edit_at INTEGER", // when pending_edit_meal was set: it lasts FIX_MINUTES
  "ALTER TABLE users ADD COLUMN recent_info TEXT",      // JSON {meal_id, index, at}: the last product given values with 🏷
  "ALTER TABLE users ADD COLUMN meal_ui TEXT",
  "ALTER TABLE users ADD COLUMN meal_ui_offer_at INTEGER",
];

export async function migrate(sql: Sql) {
  await sql.exec(SCHEMA);
  // free days were tried and removed (2026-11-06)
  await sql.exec("DROP TABLE IF EXISTS day_overrides;");
  for (const stmt of ADDED_COLUMNS) {
    try {
      await sql.run(stmt);
    } catch (e) {
      if (!/duplicate column/i.test(String(e))) throw e;
    }
  }
}
