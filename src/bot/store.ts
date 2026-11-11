import { type AliasStore, type FoodRepo, ftsExpression, queryTokens, rerank } from "../core/food-repo";
import type { Profile } from "../core/norms";
import type { Range } from "../core/week";
import { findUnit, mergeUnits, type Product, type Unit, type UnitKey, type UnitNutrition } from "../core/products";
import { rounded, scale, sum } from "../core/nutrition";
import type { Alternative, Food, FoodState, Nutrients, PersonalFood, PersonalSource, RecognizedItem } from "../core/types";
import type { Sql } from "./sql";
import { recipeItem } from "./meal-items";

export type Lang = "ru" | "en";
export type MealUi = "text" | "widget";
export type UserStatus = "pending" | "approved" | "rejected" | "banned";

export interface Onboarding {
  step: string;
  draft: Partial<Profile> & { tz?: string; lang?: Lang; target?: Range | null };
  /** editing one field of an existing profile: saved as soon as that field (and the pace after a goal) is answered */
  edit?: boolean;
  /** very first profile: greet before the first question */
  intro?: boolean;
}

export interface StatEvent {
  id: number;
  user_id: number;
  at: number;
  kind: "cmd" | "btn" | "msg" | "problem";
  name: string;
  /** the user's message, only for problems */
  text: string | null;
}

export interface User {
  id: number;
  username: string | null;
  first_name: string | null;
  lang: Lang;
  status: UserStatus;
  created_at: number;
  tz: string;
  profile: Profile | null;
  onboarding: Onboarding | null;
  pending_edit_meal: number | null;
  /** ms when pending_edit_meal was set; the fix waits for a message only for a few minutes */
  pending_edit_at: number | null;
  /** the product that last got values with 🏷: a piece weight typed right after is about it */
  recent_info: { meal_id: number; index: number; at: number } | null;
  /** custom norm; null = calculated from the profile */
  target: Range | null;
  pending_input: PendingInput | null;
  /** background of the /week picture, picked by the user to match their Telegram theme; null = light */
  theme: "light" | "dark" | null;
  /** Explicit presentation preference; null keeps text until the user opts in. */
  meal_ui: MealUi | null;
  /** First invitation attempt; stored before sending to guarantee at most one attempt. */
  meal_ui_offer_at: number | null;
}

/** What the next text message is an answer to. */
export type PendingInput =
  | { kind: "editor"; session_id: number; prompt_id: number; prompt_text?: string; reply_ids?: number[]; at: number; revision: number; chat_id: number }
  | { kind: "product_info"; meal_id: number; index: number }
  | { kind: "recipe_name"; meal_id: number | null; draft_id: number | null }
  | { kind: "recipe_servings"; draft_id: number };

export type { Alternative } from "../core/types";

/** What a meal stores per food: enough to re-scale grams later without the model. */
export interface MealItem {
  label: string;
  /** the words of the message, kept when the label shows an own product's name — used when switching back */
  parsed_label?: string;
  name_en: string;
  state: FoodState;
  food_id: string | null;
  food_name: string | null;
  match: RecognizedItem["match"];
  grams: number;
  grams_estimated: boolean;
  per100: Nutrients;
  units?: Unit[];
  per_unit?: UnitNutrition | null;
  /** counted amount ("2 шт", "½ пачки"); grams follow from the unit weight */
  count?: number | null;
  unit?: UnitKey | null;
  /** false when the unit weight is unknown and grams are only internal */
  unit_grams_known?: boolean;
  product_id?: number | null;
  /** approximate values: filled in from a generic food or converted dry → cooked */
  approx?: boolean;
  /** the measure the user wrote, shown instead of «шт» / «г»: «2 ложки кукурузы», «200 мл молока» */
  measure?: Measure;
  alternatives?: Alternative[];
  /** Recipe ingredients frozen with this entry, scaled to its amount. */
  components?: MealItem[];
  recipe_serving_grams?: number;
}

export type DayTotal = Pick<Nutrients, "kcal" | "protein" | "fat" | "carbs">;

export interface Meal {
  id: number;
  user_id: number;
  day: string;
  created_at: number;
  text: string;
  items: MealItem[];
  total: Nutrients;
}

export type Measure = "tbsp" | "tsp" | "ml";

/**
 * Spoons and millilitres the user wrote, for display only: the parser already turned them into grams (and a count),
 * and has no unit for a spoon, so «две ложки кукурузы» came out as «2 шт». A measuring scoop keeps its own unit.
 */
export function measureOf(original: string, unit: string | null): Measure | null {
  const s = original.toLowerCase();
  // a measuring scoop («мерная ложка») is a scoop, not a tablespoon
  if ((unit === null || unit === "piece") && !/мерн|scoop/u.test(s)) {
    if (/(^|[^\p{L}])ч\.\s?л|чайн\p{L}*\s+лож|teaspoon|(^|[^\p{L}])tsp(?!\p{L})/u.test(s)) return "tsp";
    // «ложк» only at a word start: «положила» is no spoon
    if (/(^|[^\p{L}])(ст\.\s?л|лож)|spoon|(^|[^\p{L}])tbsp(?!\p{L})/u.test(s)) return "tbsp";
  }
  if (/\d\s*(мл|ml)(?!\p{L})|миллилитр|millilit/u.test(s)) return "ml";
  return null;
}

export const toMealItem = (r: RecognizedItem): MealItem => ({
  // an own product is shown under its saved name ("Творог Простоквашино 5%"), not the words of this message
  label: r.match === "personal" && r.food ? r.food.name : r.parsed.label,
  parsed_label: r.parsed.label,
  name_en: r.parsed.name_en,
  state: r.parsed.state,
  food_id: r.food?.id ?? null,
  food_name: r.food?.name ?? null,
  match: r.match,
  grams: r.parsed.grams,
  grams_estimated: r.parsed.grams_estimated,
  per100: r.per100,
  count: r.parsed.count,
  unit: r.parsed.unit,
  unit_grams_known: r.unit_grams_known ?? true,
  product_id: r.product_id ?? null,
  ...(r.approx ? { approx: true } : {}),
  ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}),
  ...((m) => (m ? { measure: m } : {}))(measureOf(r.parsed.original, r.parsed.unit)),
});

export const toPersonalFood = (p: Product): PersonalFood => ({
  id: `my:${p.id}`,
  product_id: p.id,
  name: p.name,
  name_en: p.name_en,
  kind: p.kind,
  per100: p.per100,
  fallback_per100: p.base_per100,
  units: p.units,
  state: p.state,
  estimated: p.estimated,
});

/** All of a user's saved products and dishes, most recently used first. Never shared between users. */
export function personalSource(store: Store, userId: number): PersonalSource {
  return {
    async all() {
      return (await store.products(userId)).map(toPersonalFood);
    },
  };
}

/** "cottage cheese 5%" and "cottage cheese" are the same food: one saved product per food. */
export const foodKey = (nameEn: string) => nameEn.toLowerCase().replace(/[\d%.,()+-]+/g, " ").replace(/\s+/g, " ").trim();

export const itemTotal = (i: MealItem) => rounded(scale(i.per100, i.grams));
export const mealTotal = (items: MealItem[]) => rounded(sum(items.map((i) => scale(i.per100, i.grams))));

const JSON_COLUMNS = ["profile", "onboarding", "target", "pending_input", "recent_info"] as const;
type JsonColumn = (typeof JSON_COLUMNS)[number];
type UserRow = Omit<User, JsonColumn> & Record<JsonColumn, string | null>;
interface MealRow extends Omit<Meal, "items" | "total">, Nutrients {
  items: string;
}

const parseUser = (r: UserRow | null): User | null => {
  if (!r) return null;
  const u = { ...r } as Record<string, unknown>;
  for (const c of JSON_COLUMNS) u[c] = r[c] ? JSON.parse(r[c]) : null;
  return u as unknown as User;
};

const parseMeal = (r: MealRow | null): Meal | null =>
  r && {
    id: r.id, user_id: r.user_id, day: r.day, created_at: r.created_at, text: r.text,
    items: JSON.parse(r.items),
    total: { kcal: r.kcal, protein: r.protein, fat: r.fat, carbs: r.carbs, fiber: r.fiber },
  };

interface ProductRow {
  id: number; user_id: number; kind: string; name: string; name_en: string; per100: string | null; base_per100: string | null;
  state: string; units: string; recipe: string | null; total_grams: number | null; estimated: number; last_used: number;
  per_unit: string | null;
}

const parseProduct = (r: ProductRow): Product => ({
  id: r.id, user_id: r.user_id, kind: r.kind as Product["kind"], name: r.name, name_en: r.name_en,
  per100: r.per100 ? JSON.parse(r.per100) : null, base_per100: r.base_per100 ? JSON.parse(r.base_per100) : null,
  state: r.state as Product["state"], units: JSON.parse(r.units), recipe: r.recipe ? JSON.parse(r.recipe) : null,
  total_grams: r.total_grams, estimated: r.estimated === 1, last_used: r.last_used,
  ...(r.per_unit ? { per_unit: JSON.parse(r.per_unit) } : {}),
});

export const normName = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export type Store = ReturnType<typeof createStore>;

export function createStore(sql: Sql) {
  async function snapshotItems(userId: number, items: MealItem[], depth = 0): Promise<MealItem[]> {
    if (depth > 7) return items;
    return Promise.all(items.map(async (item) => {
      if (item.components) return { ...item, components: await snapshotItems(userId, item.components, depth + 1), alternatives: undefined };
      if (!item.product_id) return item;
      const row = await sql.first<ProductRow>("SELECT * FROM products WHERE id = ? AND user_id = ?", item.product_id, userId);
      const p = row && parseProduct(row);
      if (p?.kind === "food" && item.units === undefined && item.match === "personal" && JSON.stringify(item.per100) === JSON.stringify(p.per100 ?? p.base_per100))
        return { ...item, units: p.units, per_unit: p.per_unit ?? (item.unit_grams_known === false && item.unit ? { unit: item.unit, values: item.per100 } : null) };
      if (!p?.recipe?.length || p.kind !== "recipe" || !p.per100 || !p.total_grams) return item;
      const snapshot = recipeItem(p, item.grams / (p.units.find((u) => u.key === "serving")?.grams ?? p.total_grams));
      return { ...item, components: await snapshotItems(userId, snapshot.components ?? [], depth + 1), recipe_serving_grams: snapshot.recipe_serving_grams, alternatives: undefined };
    }));
  }
  async function freezeMeals(userId: number) {
    const meals = await sql.all<MealRow>("SELECT * FROM meals WHERE user_id = ?", userId);
    for (const row of meals) {
      const items = await snapshotItems(userId, JSON.parse(row.items));
      if (JSON.stringify(items) !== row.items) await sql.run("UPDATE meals SET items = ? WHERE id = ?", JSON.stringify(items), row.id);
    }
  }
  return {
    // ---- users ----
    async getUser(id: number) {
      return parseUser(await sql.first<UserRow>("SELECT * FROM users WHERE id = ?", id));
    },
    async createUser(u: { id: number; username?: string; first_name?: string; lang: Lang; status: UserStatus }, now: number) {
      await sql.run(
        "INSERT OR IGNORE INTO users (id, username, first_name, lang, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        u.id, u.username ?? null, u.first_name ?? null, u.lang, u.status, now,
      );
      return (await this.getUser(u.id))!;
    },
    async updateUser(id: number, patch: Partial<Omit<User, "id">>) {
      const entries = Object.entries(patch).map(([k, v]) =>
        [k, (JSON_COLUMNS as readonly string[]).includes(k) ? (v == null ? null : JSON.stringify(v)) : v] as const,
      );
      if (!entries.length) return;
      await sql.run(`UPDATE users SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`, ...entries.map(([, v]) => v), id);
    },
    async listUsers() {
      return (await sql.all<UserRow>("SELECT * FROM users ORDER BY created_at")).map((r) => parseUser(r)!);
    },
    async claimMealUiOffer(id: number, at: number) {
      const result = await sql.run("UPDATE users SET meal_ui_offer_at = ? WHERE id = ? AND meal_ui_offer_at IS NULL AND meal_ui IS NULL", at, id);
      return result.changes === 1;
    },

    // ---- meals ----
    snapshotMealItems: snapshotItems,
    async addMeal(userId: number, day: string, now: number, text: string, items: MealItem[]) {
      items = await snapshotItems(userId, items);
      const t = mealTotal(items);
      const { lastId } = await sql.run(
        "INSERT INTO meals (user_id, day, created_at, text, items, kcal, protein, fat, carbs, fiber) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        userId, day, now, text, JSON.stringify(items), t.kcal, t.protein, t.fat, t.carbs, t.fiber,
      );
      return (await this.getMeal(lastId))!;
    },
    async getMeal(id: number): Promise<Meal | null> {
      const meal = parseMeal(await sql.first<MealRow>("SELECT * FROM meals WHERE id = ?", id));
      if (!meal) return null;
      const items = await snapshotItems(meal.user_id, meal.items);
      if (JSON.stringify(items) !== JSON.stringify(meal.items)) {
        await sql.run("UPDATE meals SET items = ? WHERE id = ?", JSON.stringify(items), id);
        meal.items = items;
      }
      return meal;
    },
    async restoreMeal(meal: Meal) {
      const t = meal.total;
      await sql.run("INSERT OR IGNORE INTO meals (id, user_id, day, created_at, text, items, kcal, protein, fat, carbs, fiber) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        meal.id, meal.user_id, meal.day, meal.created_at, meal.text, JSON.stringify(meal.items), t.kcal, t.protein, t.fat, t.carbs, t.fiber);
      return this.getMeal(meal.id);
    },
    async lastMeal(userId: number) {
      return parseMeal(await sql.first<MealRow>("SELECT * FROM meals WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", userId));
    },
    async updateMealItems(id: number, items: MealItem[]) {
      const owner = await sql.first<{ user_id: number }>("SELECT user_id FROM meals WHERE id = ?", id);
      if (owner) items = await snapshotItems(owner.user_id, items);
      const t = mealTotal(items);
      await sql.run(
        "UPDATE meals SET items = ?, kcal = ?, protein = ?, fat = ?, carbs = ?, fiber = ? WHERE id = ?",
        JSON.stringify(items), t.kcal, t.protein, t.fat, t.carbs, t.fiber, id,
      );
      return (await this.getMeal(id))!;
    },
    async deleteMeal(id: number) {
      await sql.run("DELETE FROM meals WHERE id = ?", id);
    },
    async mealsOfDay(userId: number, day: string) {
      return (await sql.all<MealRow>("SELECT * FROM meals WHERE user_id = ? AND day = ? ORDER BY created_at", userId, day)).map(
        (r) => parseMeal(r)!,
      );
    },
    /** Per-day totals in [from, to]; days without meals are absent. */
    async dayTotals(userId: number, from: string, to: string) {
      const rows = await sql.all<DayTotal & { day: string }>(
        `SELECT day, SUM(kcal) AS kcal, SUM(protein) AS protein, SUM(fat) AS fat, SUM(carbs) AS carbs
         FROM meals WHERE user_id = ? AND day >= ? AND day <= ? GROUP BY day`,
        userId, from, to,
      );
      return Object.fromEntries(rows.map(({ day, ...t }) => [day, t])) as Record<string, DayTotal>;
    },

    // ---- personal products and dishes ----
    async products(userId: number) {
      return (await sql.all<ProductRow>("SELECT * FROM products WHERE user_id = ? ORDER BY last_used DESC, id DESC", userId)).map(parseProduct);
    },
    async getProduct(id: number) {
      const r = await sql.first<ProductRow>("SELECT * FROM products WHERE id = ?", id);
      return r ? parseProduct(r) : null;
    },
    /**
     * One saved product per food: the same name, or (for foods) the same generic food, replaces the saved one.
     * Given values win; units the new data does not mention are kept. `replaced` is the old name when it differs.
     */
    async saveProduct(userId: number, p: Omit<Product, "id" | "user_id" | "last_used">, now: number) {
      const norm = normName(p.name);
      const all = await this.products(userId);
      const prev = all.find((x) => normName(x.name) === norm)
        ?? (p.kind === "food" ? all.find((x) => x.kind === "food" && foodKey(x.name_en) === foodKey(p.name_en)) : undefined)
        ?? null;
      // Freeze legacy entries before changing a template they still refer to.
      if (prev) await freezeMeals(userId);
      const merged = prev
        ? {
          ...p,
          per100: p.per100 ?? prev.per100,
          base_per100: p.base_per100 ?? prev.base_per100,
          state: p.per100 ? p.state : prev.state,
          units: mergeUnits(prev.units, p.units),
          per_unit: p.per_unit === undefined ? (p.per100 ? null : prev.per_unit) : p.per_unit,
          recipe: p.recipe ?? prev.recipe,
          total_grams: p.total_grams ?? prev.total_grams,
          estimated: p.per100 ? p.estimated : prev.estimated,
        }
        : p;
      if (merged.per_unit) {
        const grams = findUnit(merged.per_unit.unit, merged.units)?.grams;
        merged.per100 = grams ? scale(merged.per_unit.values, 10000 / grams) : merged.per_unit.values;
      }
      const j = (v: unknown) => (v == null ? null : JSON.stringify(v));
      if (prev) {
        await sql.run(
          `UPDATE products SET kind = ?, name = ?, name_norm = ?, name_en = ?, per100 = ?, base_per100 = ?, state = ?, units = ?,
           recipe = ?, total_grams = ?, estimated = ?, last_used = ?, per_unit = ? WHERE id = ?`,
          merged.kind, merged.name, norm, merged.name_en, j(merged.per100), j(merged.base_per100), merged.state, j(merged.units),
          j(merged.recipe), merged.total_grams, merged.estimated ? 1 : 0, now, j(merged.per_unit), prev.id,
        );
        const replaced = normName(prev.name) !== norm ? prev.name : null;
        return { product: (await this.getProduct(prev.id))!, updated: true, replaced };
      }
      const { lastId } = await sql.run(
        `INSERT INTO products (user_id, kind, name, name_norm, name_en, per100, base_per100, state, units, recipe, total_grams, estimated, last_used, per_unit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        userId, p.kind, p.name, norm, p.name_en, j(p.per100), j(p.base_per100), p.state, j(p.units), j(p.recipe), p.total_grams,
        p.estimated ? 1 : 0, now, j(p.per_unit),
      );
      return { product: (await this.getProduct(lastId))!, updated: false, replaced: null as string | null };
    },
    async restoreProduct(p: Product) {
      const j = (v: unknown) => v == null ? null : JSON.stringify(v);
      const r = await sql.run("INSERT OR IGNORE INTO products (id,user_id,kind,name,name_norm,name_en,per100,base_per100,state,units,recipe,total_grams,estimated,last_used,per_unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        p.id, p.user_id, p.kind, p.name, normName(p.name), p.name_en, j(p.per100), j(p.base_per100), p.state, j(p.units), j(p.recipe), p.total_grams, p.estimated ? 1 : 0, p.last_used, j(p.per_unit));
      return r.changes === 1;
    },
    /** An editor restores the full snapshot, including removed or formerly unknown unit weights. */
    async replaceProduct(p: Product) {
      await freezeMeals(p.user_id);
      const j = (v: unknown) => v == null ? null : JSON.stringify(v);
      await sql.run("UPDATE products SET per100=?,base_per100=?,state=?,units=?,estimated=?,last_used=?,per_unit=? WHERE id=? AND user_id=?",
        j(p.per100), j(p.base_per100), p.state, j(p.units), p.estimated ? 1 : 0, p.last_used, j(p.per_unit), p.id, p.user_id);
      return (await this.getProduct(p.id))!;
    },
    async deleteProduct(id: number, userId: number) {
      const p = await this.getProduct(id);
      if (p?.user_id === userId) await freezeMeals(userId);
      await sql.run("DELETE FROM products WHERE id = ? AND user_id = ?", id, userId);
    },
    async touchProduct(id: number, now: number) {
      await sql.run("UPDATE products SET last_used = ? WHERE id = ?", now, id);
    },
    async addProductDraft(userId: number, now: number, data: unknown) {
      const { lastId } = await sql.run("INSERT INTO product_drafts (user_id, created_at, data) VALUES (?, ?, ?)", userId, now, JSON.stringify(data));
      return lastId;
    },
    async isEditorPrompt(userId: number, chatId: number, promptId: number) {
      return Boolean(await sql.first("SELECT id FROM product_drafts WHERE user_id = ? AND json_extract(data, '$.kind') = 'editor_prompt' AND json_extract(data, '$.prompt_id') = ? AND json_extract(data, '$.chat_id') = ? LIMIT 1", userId, promptId, chatId));
    },
    async getProductDraft<T>(id: number, userId: number) {
      const r = await sql.first<{ data: string }>("SELECT data FROM product_drafts WHERE id = ? AND user_id = ?", id, userId);
      return r ? JSON.parse(r.data) as T : null;
    },
    async claimProductDraft(id: number, userId: number, previous: string, data: unknown) {
      const r = await sql.run("UPDATE product_drafts SET data = ? WHERE id = ? AND user_id = ? AND data = ?", JSON.stringify(data), id, userId, previous);
      return r.changes === 1;
    },
    async updateProductDraft(id: number, userId: number, data: unknown) {
      await sql.run("UPDATE product_drafts SET data = ? WHERE id = ? AND user_id = ?", JSON.stringify(data), id, userId);
    },
    async takeProductDraft<T>(id: number, userId: number) {
      const r = await sql.first<{ data: string }>("SELECT data FROM product_drafts WHERE id = ? AND user_id = ?", id, userId);
      if (!r) return null;
      await sql.run("DELETE FROM product_drafts WHERE id = ?", id);
      return JSON.parse(r.data) as T;
    },

    // ---- drafts ("info" answers) ----
    async addDraft(userId: number, now: number, text: string, items: MealItem[]) {
      const { lastId } = await sql.run(
        "INSERT INTO drafts (user_id, created_at, text, items) VALUES (?, ?, ?, ?)", userId, now, text, JSON.stringify(items),
      );
      return lastId;
    },
    async takeDraft(id: number, userId: number) {
      const r = await sql.first<{ text: string; items: string }>("SELECT text, items FROM drafts WHERE id = ? AND user_id = ?", id, userId);
      if (!r) return null;
      await sql.run("DELETE FROM drafts WHERE id = ?", id);
      return { text: r.text, items: JSON.parse(r.items) as MealItem[] };
    },

    // ---- weight ----
    async setWeight(userId: number, day: string, kg: number) {
      await sql.run("INSERT OR REPLACE INTO weights (user_id, day, kg) VALUES (?, ?, ?)", userId, day, kg);
    },

    // ---- limits ----
    async messagesToday(userId: number, day: string) {
      return (await sql.first<{ messages: number }>("SELECT messages FROM usage WHERE user_id = ? AND day = ?", userId, day))?.messages ?? 0;
    },
    async callsSince(userId: number, ts: number) {
      return (await sql.first<{ n: number }>("SELECT count(*) AS n FROM recent_calls WHERE user_id = ? AND ts >= ?", userId, ts))?.n ?? 0;
    },
    async recordCall(userId: number, day: string, now: number, cost: number) {
      await sql.run(
        `INSERT INTO usage (user_id, day, messages, cost) VALUES (?, ?, 1, ?)
         ON CONFLICT (user_id, day) DO UPDATE SET messages = messages + 1, cost = cost + excluded.cost`,
        userId, day, cost,
      );
      await sql.run("INSERT INTO recent_calls (user_id, ts) VALUES (?, ?)", userId, now);
      await sql.run("DELETE FROM recent_calls WHERE ts < ?", now - 3600_000);
    },

    // ---- usage statistics ----
    async addEvent(e: Omit<StatEvent, "id">) {
      await sql.run("INSERT INTO events (user_id, at, kind, name, text) VALUES (?, ?, ?, ?, ?)", e.user_id, e.at, e.kind, e.name, e.text);
    },
    async eventsSince(at: number) {
      return sql.all<StatEvent>("SELECT * FROM events WHERE at >= ? ORDER BY id", at);
    },
    async pruneEvents(before: number) {
      await sql.run("DELETE FROM events WHERE at < ?", before);
    },

    // ---- food lookup ----
    aliases(): AliasStore {
      return {
        async get(key) {
          const r = await sql.first<{ food_id: string }>("SELECT food_id FROM aliases WHERE key = ?", key);
          if (r) await sql.run("UPDATE aliases SET hits = hits + 1 WHERE key = ?", key);
          return r?.food_id ?? null;
        },
        async put(key, foodId) {
          await sql.run("INSERT OR REPLACE INTO aliases (key, food_id, hits) VALUES (?, ?, 0)", key, foodId);
        },
      };
    },
    async forgetAlias(key: string) {
      await sql.run("DELETE FROM aliases WHERE key = ?", key);
    },
    foods(): FoodRepo {
      return {
        async search(query, limit) {
          const tokens = queryTokens(query);
          if (!tokens.length) return [];
          const hits = await sql.all<Food>(
            `SELECT f.id, f.source, f.name, f.name_fr, f.kcal, f.protein, f.fat, f.carbs, f.fiber
             FROM foods_fts JOIN foods f ON f.rowid = foods_fts.rowid
             WHERE foods_fts MATCH ? ORDER BY bm25(foods_fts) LIMIT 300`,
            ftsExpression(tokens),
          );
          return rerank(tokens, hits).slice(0, limit);
        },
        async get(id) {
          return sql.first<Food>("SELECT id, source, name, name_fr, kcal, protein, fat, carbs, fiber FROM foods WHERE id = ?", id);
        },
      };
    },
  };
}
