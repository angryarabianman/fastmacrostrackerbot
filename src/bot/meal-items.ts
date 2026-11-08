import type { Ingredient, Product } from "../core/products";
import { scale, sum } from "../core/nutrition";
import type { MealItem } from "./store";

/** Snapshot ingredients at logging time; later recipe edits must not rewrite yesterday's meal. */
export function recipeItem(p: Product, count = 1): MealItem {
  const portion = p.units.find((u) => u.key === "serving")?.grams ?? p.total_grams ?? 0;
  const grams = portion * count;
  const factor = p.total_grams ? grams / p.total_grams : count;
  return {
    label: p.name, parsed_label: p.name, name_en: p.name_en, state: "unknown", food_id: `my:${p.id}`,
    food_name: p.name, match: "personal", grams, grams_estimated: false,
    per100: p.per100!, product_id: p.id, count, unit: "serving", unit_grams_known: true,
    recipe_serving_grams: portion,
    components: (p.recipe ?? []).map((i) => ingredientItem(i, factor)),
    ...(p.estimated ? { approx: true } : {}),
  };
}

function ingredientItem(i: Ingredient, factor: number): MealItem {
  const saved = i as Partial<MealItem>;
  const item: MealItem = {
    ...saved, label: i.label, name_en: saved.name_en ?? i.label, state: saved.state ?? "unknown",
    food_id: saved.food_id ?? null, food_name: saved.food_name ?? null, match: saved.match ?? "manual",
    grams: i.grams, grams_estimated: saved.grams_estimated ?? false, per100: { ...i.per100 },
  };
  return scaleItem(item, factor);
}

export function scaleItem(item: MealItem, factor: number): MealItem {
  return { ...item, grams: item.grams * factor, ...(item.count ? { count: item.count * factor } : {}),
    ...(item.components ? { components: item.components.map((x) => scaleItem(x, factor)) } : {}),
  };
}

export function leaves(items: MealItem[], prefix = ""): { path: string; item: MealItem }[] {
  return items.flatMap((item, i) => {
    const path = prefix ? `${prefix}.${i}` : String(i);
    return item.components?.length ? leaves(item.components, path) : [{ path, item }];
  });
}

export function itemAt(items: MealItem[], path: string): MealItem | undefined {
  if (!/^\d+(?:\.\d+){0,7}$/.test(path)) return;
  let current: MealItem | undefined;
  for (const i of path.split(".").map(Number)) {
    current = items[i];
    if (!current) return;
    items = current.components ?? [];
  }
  return current;
}

/** Change one leaf; preserve the original dish's rounding and cooked/raw weight ratio. */
export function changeItem(items: MealItem[], path: string, next: MealItem | null): MealItem[] {
  const [head, ...tail] = path.split(".");
  return items.flatMap((item, i) => {
    if (String(i) !== head) return [item];
    if (!tail.length) return next ? [next] : [];
    if (!item.components) return [item];
    const components = changeItem(item.components, tail.join("."), next);
    if (!components.length) return [];
    const before = sum(item.components.map((x) => scale(x.per100, x.grams)));
    const after = sum(components.map((x) => scale(x.per100, x.grams)));
    const total = scale(item.per100, item.grams);
    for (const k of ["kcal", "protein", "fat", "carbs", "fiber"] as const) total[k] = Math.max(0, total[k] - before[k] + after[k]);
    const raw = item.components.reduce((a, x) => a + x.grams, 0);
    const grams = components.reduce((a, x) => a + x.grams, 0) * (raw > 0 ? item.grams / raw : 1);
    return [{ ...item, grams, per100: scale(total, 10000 / grams), components, alternatives: undefined }];
  });
}

export function addItems(current: MealItem[], additions: MealItem[]): MealItem[] {
  if (current.length !== 1 || !current[0].components) return [...current, ...additions];
  const parent = current[0];
  const components = [...parent.components!, ...additions];
  const ratio = parent.grams / parent.components!.reduce((a, x) => a + x.grams, 0);
  const grams = parent.grams + additions.reduce((a, x) => a + x.grams, 0) * ratio;
  const total = sum([scale(parent.per100, parent.grams), ...additions.map((x) => scale(x.per100, x.grams))]);
  return [{ ...parent, components, grams, per100: scale(total, 10000 / grams), alternatives: undefined }];
}

/** Only a number (optionally with g/kg), never a second food interpreted as an edit. */
export function inputAmount(text: string, weight: boolean): number | null {
  const m = text.trim().match(weight
    ? /^(\d+(?:[.,]\d+)?)\s*(г|гр|грамм(?:а|ов)?|g|кг|kg)?\.?$/iu
    : /^(\d+(?:[.,]\d+)?)\s*(?:порц[а-я]*|шт|servings?|pcs|pieces?)?\.?$/iu);
  if (!m) return null;
  const n = Number(m[1].replace(",", ".")) * (weight && /^(кг|kg)$/i.test(m[2] ?? "") ? 1000 : 1);
  return Number.isFinite(n) && n > 0 && n <= (weight ? 10000 : 100) ? n : null;
}
