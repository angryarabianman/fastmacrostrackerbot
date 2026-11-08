// Personal products: a user's own label values, piece/pack weights and saved dishes. Pure functions only.
import { scale, sum } from "./nutrition";
import type { FoodState, Nutrients } from "./types";

export const UNIT_KEYS = ["piece", "pack", "scoop", "slice", "serving"] as const;
export type UnitKey = (typeof UNIT_KEYS)[number];

/** A countable amount of a product. grams null: the label gives values per unit and the weight is unknown. */
export interface Unit {
  key: UnitKey;
  grams: number | null;
}

/** Label values per unit stay fixed when its measured weight is corrected. */
export interface UnitNutrition { unit: UnitKey; values: Nutrients }

/** Which state the label values describe. Labels are for the product as sold, so dry/raw unless said otherwise. */
export type LabelState = "dry" | "raw" | "as_is";

/** What the model reads out of "в 100 г: 120 ккал Б 20 Ж 5 У 3", "1 шт = 60 г", "батончик 40 г: 210 ккал…". */
export interface ProductInfo {
  name: string | null;
  name_en: string | null;
  /** values are per 100 g (or ml) or per one unit */
  basis: "per100" | "per_unit" | null;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  unit: Unit | null;
  state: LabelState | null;
  /** the model's estimate of one unit's weight when values are per unit and no weight was written */
  typical_unit_grams?: number | null;
}

export interface Ingredient {
  label: string;
  grams: number;
  per100: Nutrients;
}

export interface Product {
  id: number;
  user_id: number;
  kind: "food" | "recipe";
  name: string;
  name_en: string;
  /** own values per 100 g; null = use base_per100 (only a piece/pack weight was given) */
  per100: Nutrients | null;
  /** nutrition of the closest generic food, for products without their own values */
  base_per100: Nutrients | null;
  state: LabelState;
  units: Unit[];
  per_unit?: UnitNutrition | null;
  /** recipes: the ingredients as logged */
  recipe: Ingredient[] | null;
  /** recipes: weight of the whole dish (cooked weight if given, else the sum of ingredients) */
  total_grams: number | null;
  /** true when some of the own values were filled in from the base food */
  estimated: boolean;
  last_used: number;
}

type Given = Partial<Record<"kcal" | "protein" | "fat" | "carbs", number | null>>;

const r1 = (x: number) => Math.round(x * 10) / 10;
const known = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;

/**
 * Fills the values a label did not give. Calories and macros are tied by 4/4/9 kcal per gram, so any three give
 * the fourth exactly; with fewer, the missing macros follow the base food's proportions (estimated).
 */
export function completeNutrients(given: Given, base: Nutrients | null): { per100: Nutrients; estimated: boolean; mismatch: boolean } {
  let { kcal, protein, fat, carbs } = given;
  let estimated = false;

  if (!known(carbs) && known(kcal) && known(protein) && known(fat)) carbs = Math.max(0, (kcal - 4 * protein - 9 * fat) / 4);
  else if (!known(kcal) && known(protein) && known(fat) && known(carbs)) kcal = 4 * protein + 4 * carbs + 9 * fat;
  else if (!known(fat) && known(kcal) && known(protein) && known(carbs)) fat = Math.max(0, (kcal - 4 * protein - 4 * carbs) / 9);
  else if (!known(protein) && known(kcal) && known(fat) && known(carbs)) protein = Math.max(0, (kcal - 9 * fat - 4 * carbs) / 4);

  if (!(known(kcal) && known(protein) && known(fat) && known(carbs))) {
    estimated = true;
    const knownEnergy = 4 * (protein ?? 0) + 9 * (fat ?? 0) + 4 * (carbs ?? 0);
    // without calories on the label, take the base food's — but never less than the macros we know already hold
    if (!known(kcal)) kcal = Math.max(base?.kcal ?? 0, knownEnergy);
    // energy left for the unknown macros is split as in the base food; with no base food it all goes to carbs
    const left = Math.max(0, kcal - knownEnergy);
    const parts = {
      protein: known(protein) ? 0 : 4 * (base?.protein ?? 0),
      fat: known(fat) ? 0 : 9 * (base?.fat ?? 0),
      carbs: known(carbs) ? 0 : 4 * (base?.carbs ?? 0),
    };
    const totalParts = parts.protein + parts.fat + parts.carbs;
    if (totalParts === 0) {
      if (!known(carbs)) carbs = left / 4;
      else if (!known(fat)) fat = left / 9;
    }
    const share = (k: keyof typeof parts) => (totalParts > 0 ? (left * parts[k]) / totalParts : 0);
    if (!known(protein)) protein = share("protein") / 4;
    if (!known(fat)) fat = share("fat") / 9;
    if (!known(carbs)) carbs = share("carbs") / 4;
  }

  const fromMacros = 4 * protein! + 4 * carbs! + 9 * fat!;
  const mismatch = kcal! > 40 && Math.abs(fromMacros - kcal!) / kcal! > 0.25;
  return {
    per100: { kcal: r1(kcal!), protein: r1(protein!), fat: r1(fat!), carbs: r1(carbs!), fiber: base?.fiber ?? 0 },
    estimated,
    mismatch,
  };
}

const hasValues = (i: ProductInfo) => [i.kcal, i.protein, i.fat, i.carbs].some(known);

/**
 * Label values → per 100 g. Values per unit are divided by the unit weight; without a weight they are kept as they
 * are and the unit is treated as weighing 100 g, so "2 шт" still multiplies correctly.
 */
export function infoToProduct(info: ProductInfo, base: Nutrients | null, unitWeightHint: number | null = null): {
  per100: Nutrients | null; units: Unit[]; state: LabelState; estimated: boolean; mismatch: boolean;
} {
  const units: Unit[] = info.unit ? [info.unit] : [];
  const state = info.state ?? "dry";
  if (!hasValues(info)) return { per100: null, units, state, estimated: false, mismatch: false };

  let given: Given = { kcal: info.kcal, protein: info.protein, fat: info.fat, carbs: info.carbs };
  let estimatedWeight = false;
  if (info.basis === "per_unit") {
    let grams = info.unit?.grams ?? null;
    // weight not written: the entry's own piece weight, else the model's typical one — approximate either way
    if (!grams && unitWeightHint && unitWeightHint > 0) {
      grams = Math.round(unitWeightHint);
      units.splice(0, units.length, { key: info.unit?.key ?? "piece", grams });
      estimatedWeight = true;
    }
    if (grams) {
      const k = 100 / grams;
      given = Object.fromEntries(Object.entries(given).map(([key, v]) => [key, known(v) ? v * k : v]));
    } else {
      // weight unknown: a unit stands for "100 g" internally; generic per-100 g values would not fit that scale
      units.splice(0, units.length, { key: info.unit?.key ?? "piece", grams: null });
      base = null;
    }
  }
  const c = completeNutrients(given, base);
  return { per100: c.per100, units, state, estimated: c.estimated || estimatedWeight, mismatch: c.mismatch };
}

/** Merges new info into a saved product: given fields win, the rest is kept. */
export function mergeUnits(old: Unit[], fresh: Unit[]): Unit[] {
  const byKey = new Map(old.map((u) => [u.key, u]));
  for (const u of fresh) byKey.set(u.key, u);
  return [...byKey.values()];
}

/** Units that mean "one item" of a food; a pack is many items and never stands for one. */
const SINGLE: UnitKey[] = ["piece", "slice", "scoop", "serving"];

/**
 * A unit typed for an entry of a meal. People answer "1 шт = 23 г" about an entry counted in slices («4 ломтика»):
 * the weight is of one item of that entry, so it is kept under the entry's unit and the entry's count applies.
 */
export function unitForEntry(given: Unit, entryUnit: UnitKey | null): Unit {
  if (!entryUnit || given.key === entryUnit) return given;
  return SINGLE.includes(given.key) && SINGLE.includes(entryUnit) ? { ...given, key: entryUnit } : given;
}

/**
 * The saved unit an amount is counted in. A slice of bread is its piece and the other way round (saved as «1 шт»,
 * eaten as «4 ломтика»); a plain count of a dish is its serving.
 */
export function findUnit(unit: UnitKey | null, units: Unit[]): Unit | undefined {
  const by = (k: UnitKey) => units.find((x) => x.key === k);
  const exact = unit ? by(unit) : undefined;
  if (exact) return exact;
  if (unit === "slice") return by("piece");
  if (unit === "piece") return by("slice") ?? by("serving");
  return unit === null ? by("serving") : undefined;
}

/** Grams for "2 шт" / "полпачки": count × unit weight; per-unit products without a weight count 100 g a unit. */
export function gramsFor(count: number, unit: UnitKey | null, units: Unit[]): number | null {
  const u = findUnit(unit, units);
  if (!u) return null;
  return count * (u.grams ?? 100);
}

const COOKED: FoodState[] = ["cooked", "boiled", "fried", "baked", "grilled"];

/** Label values are for dry/raw food but the user ate it cooked: the generic food tells by how much per 100 g changes. */
export function needsCookedConversion(labelState: LabelState, eatenState: FoodState): boolean {
  return labelState !== "as_is" && COOKED.includes(eatenState);
}

/** Ratio of cooked to dry/raw energy per 100 g (pasta ≈ 0.4, chicken ≈ 1.4). null if it does not look sane. */
export function cookedFactor(dryOrRaw: Nutrients, cooked: Nutrients): number | null {
  if (dryOrRaw.kcal <= 0) return null;
  const f = cooked.kcal / dryOrRaw.kcal;
  return f >= 0.2 && f <= 2 ? f : null;
}

export function applyFactor(n: Nutrients, f: number): Nutrients {
  return { kcal: r1(n.kcal * f), protein: r1(n.protein * f), fat: r1(n.fat * f), carbs: r1(n.carbs * f), fiber: r1(n.fiber * f) };
}

/** A saved dish: per 100 g over the whole dish; a serving is the whole dish unless a cooked total weight is known. */
export function recipeNutrition(parts: Ingredient[], cookedGrams: number | null): { per100: Nutrients; totalGrams: number } {
  const raw = parts.reduce((a, p) => a + p.grams, 0);
  const totalGrams = cookedGrams && cookedGrams > 0 ? cookedGrams : raw;
  const t = sum(parts.map((p) => scale(p.per100, p.grams)));
  return { per100: applyFactor(t, totalGrams > 0 ? 100 / totalGrams : 0), totalGrams };
}

/** The values a product is counted with: its own, or the base food's when only weights were given. */
export const effectivePer100 = (p: Pick<Product, "per100" | "base_per100">): Nutrients | null => p.per100 ?? p.base_per100;
