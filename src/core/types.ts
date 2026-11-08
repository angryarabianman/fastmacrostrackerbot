import type { LabelState, Unit, UnitKey, UnitNutrition } from "./products";

export type Intent = "log" | "info" | "edit_last" | "weight" | "save_product" | "save_recipe" | "recipe" | "other";

export const FOOD_STATES = ["raw", "dry", "cooked", "boiled", "fried", "baked", "grilled", "unknown"] as const;
export type FoodState = (typeof FOOD_STATES)[number];

/** Per 100 g. carbs are net of fiber (EU convention). */
export interface Nutrients {
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
}

export interface Food extends Nutrients {
  id: string; // "usda:171077", "ciqual:36017", "cofid:12-551"
  source: string;
  name: string;
  /** CIQUAL only: the original French name; its English name is a translation and sometimes misleading */
  name_fr?: string | null;
}

export interface ParsedItem {
  original: string;
  /** short display name in the user's language, e.g. "Куриная грудка, сырая" */
  label: string;
  name_en: string;
  search: string[];
  state: FoodState;
  grams: number;
  grams_estimated: boolean;
  /** counted amount: "2 яйца" → 2 × piece; grams then come from the user's own unit weight if there is one */
  count: number | null;
  unit: UnitKey | null;
  dish: string | null;
  /** the user's saved dish this item is, by its exact saved name (the parser sees the names) */
  saved_dish?: string | null;
  /** the user's own label values for this food, word for word ("на 100г 250 ккал Б 12"); read by the label reader */
  label_text?: string | null;
}

export interface EditOp {
  /** "values": own label values for a food already logged; they are changed with its 🏷 button, not by an edit */
  action: "set_grams" | "remove" | "replace" | "add" | "values";
  target: string | null;
  grams: number | null;
  item_index: number | null;
}

export interface ParseResult {
  intent: Intent;
  items: ParsedItem[];
  weight_kg: number | null;
  edits: EditOp[];
  /** save_product / save_recipe: what to call it */
  product_name: string | null;
  /** save_recipe / recipe: weight of the finished dish */
  total_grams: number | null;
  /** recipe: how many pieces or servings it makes, when the recipe says */
  servings: number | null;
}

export interface Usage {
  step: "parse" | "pick";
  promptTokens: number;
  completionTokens: number;
  cost: number; // USD, as reported by OpenRouter
  latencyMs: number;
}

/** One of the user's own products or dishes, offered to the pick step next to database entries. */
export interface PersonalFood {
  id: string; // "my:12"
  product_id: number;
  name: string;
  /** generic English name ("egg", "cottage cheese 5%") — lets the model tell a saved "Яйцо" from chicken */
  name_en: string;
  kind: "food" | "recipe";
  /** null: only unit weights are known — nutrition then comes from the best database match */
  per100: Nutrients | null;
  /** generic values saved with the product, used if the database has no match this time */
  fallback_per100: Nutrients | null;
  units: Unit[];
  state: LabelState;
  /** some of its values were filled in from a generic food */
  estimated: boolean;
}

/** All of the user's saved products and dishes (most recently used first); the model decides which items they are. */
export interface PersonalSource {
  all(): Promise<PersonalFood[]>;
}

/** Another match for an item, to switch to with "🔄 Другой вариант" without asking the model again. */
export interface Alternative {
  ref: string; // "my:12", "usda:171077"
  label: string;
  per100: Nutrients;
  units?: Unit[];
  per_unit?: UnitNutrition | null;
  product_id?: number;
}

export interface RecognizedItem {
  parsed: ParsedItem;
  /** null when nothing in the DB fit and the model estimated the values */
  food: Food | null;
  /** personal: one of the user's saved products or dishes; manual: values typed for this one entry and not saved */
  match: "db" | "cache" | "estimate" | "none" | "personal" | "manual";
  per100: Nutrients;
  total: Nutrients;
  product_id?: number | null;
  /** values are approximate: filled in from a generic food or converted dry → cooked */
  approx?: boolean;
  /** false when grams come from a unit whose weight is unknown (values per piece) */
  unit_grams_known?: boolean;
  alternatives?: Alternative[];
}

export interface Recognition {
  intent: Intent;
  items: RecognizedItem[];
  total: Nutrients;
  weightKg: number | null;
  edits: EditOp[];
  usage: Usage[];
  warnings: string[];
  productName: string | null;
  totalGrams: number | null;
  servings: number | null;
}
