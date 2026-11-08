import { scale } from "../core/nutrition";
import { findUnit, mergeUnits, type Unit, type UnitKey, type UnitNutrition } from "../core/products";
import type { Nutrients } from "../core/types";
import type { MealItem } from "./store";
import { inputAmount } from "./meal-items";

export const MACROS = ["kcal", "protein", "fat", "carbs"] as const;
export type Macro = typeof MACROS[number];
export type MacroPatch = Partial<Pick<Nutrients, Macro>>;
export type MacroBasis = "per100" | "per_unit";
export type Quantity = { grams: number; measure?: "ml" } | { count: number; unit: UnitKey };
export type MacroInputResult = { patch: MacroPatch }
  | { error: "format" | "negative" | "tooMany" | "duplicate" | "mixedUnits" }
  | { error: "range"; field: Macro; max: number };

/** Without an open input mode, a sequence like "90 - - -" needs guidance, never food recognition. */
export function isMacroSequence(text: string): boolean {
  const values = text.trim().split(/[\s;/]+/u);
  return (values.length > 1 || /^[-–—]$/u.test(values[0]))
    && values.every((value) => /^(?:-?\d+(?:[.,]\d+)?|[-–—])$/u.test(value));
}

/** Positional values follow kcal, protein, fat, carbs; omitted fields keep their previous values. */
export function macroInput(text: string, basis: MacroBasis): MacroPatch | null {
  const result = parseMacroInput(text, basis);
  return "patch" in result ? result.patch : null;
}

export function parseMacroInput(text: string, basis: MacroBasis): MacroInputResult {
  let source = text.trim();
  // A matching heading is optional; changing basis always requires the explicit button.
  source = source.replace(basis === "per100" ? /^(?:на|в|per)\s*100\s*(?:г|g)\s*:?\s*/iu : /^(?:на|в|per)\s*1\s*(?:шт\.?|pc|piece)\s*:?\s*/iu, "");
  source = source.replace(/^(?:кбжу|kbju|macros)\s*:?\s*/iu, "");
  if (/\d\s*(?:кг|г|kg|g|шт\.?|pcs?|pieces?)(?=\s|[,;:=]|$)/iu.test(source)) return { error: "mixedUnits" };
  if (/(?:^|[\s:;=/])-\d/u.test(source)) return { error: "negative" };
  if (isMacroSequence(source) && source.split(/[\s;/]+/u).length > 4) return { error: "tooMany" };
  const number = "\\d+(?:[.,]\\d+)?";
  const value = `(?:${number}|[-–—])`;
  const positional = new RegExp(`^${value}(?:[\\s;/]+${value}){0,3}$`, "u").test(source);
  const patch: MacroPatch = {};
  if (positional) source.split(/[\s;/]+/u).forEach((value, i) => {
    if (!/^[-–—]$/u.test(value)) patch[MACROS[i]] = Number(value.replace(",", "."));
  });
  else {
    const labels = "калорийность|калории|белки|белок|жиры|углеводы|protein|carbs|ккал|kcal|fat|б|ж|у|p|f|c";
    const pattern = new RegExp(`(${labels})\\s*[:=]?\\s*(${number})|(${number})\\s*(${labels})`, "giu");
    let remainder = source;
    for (const m of source.matchAll(pattern)) {
      const label = (m[1] ?? m[4]).toLowerCase();
      const key: Macro = /^(калорийность|калории|ккал|kcal)$/.test(label) ? "kcal"
        : /^(белки|белок|protein|б|p)$/.test(label) ? "protein" : /^(жиры|fat|ж|f)$/.test(label) ? "fat" : "carbs";
      if (patch[key] !== undefined) return { error: "duplicate" };
      patch[key] = Number((m[2] ?? m[3]).replace(",", "."));
      remainder = remainder.replace(m[0], "");
    }
    if (remainder.replace(/[\s,;]+/g, "") || !Object.keys(patch).length) return { error: "format" };
  }
  for (const field of MACROS) {
    const max = basis === "per100" ? field === "kcal" ? 950 : 100 : field === "kcal" ? 5000 : 500;
    if (patch[field] !== undefined && (!Number.isFinite(patch[field]) || patch[field]! > max)) return { error: "range", field, max };
  }
  return { patch };
}

export function quantityInput(text: string): Quantity | null {
  const grams = inputAmount(text, true);
  if (grams !== null) return { grams };
  const ml = text.match(/^(\d+(?:[.,]\d+)?)\s*(?:мл|ml)$/iu);
  if (ml) { const grams = Number(ml[1].replace(",", ".")); return grams > 0 && grams <= 10000 ? { grams, measure: "ml" } : null; }
  const m = text.match(/^(\d+(?:[.,]\d+)?)\s*(шт\.?|штук[аи]?|pcs?|pieces?|ломт\.?|ломтик[аи]?|slices?|порц\.?|порци[яий]|servings?|уп\.?|пачк[аи]|packs?|скуп[аы]?|scoops?)$/iu);
  if (!m) return null;
  const count = Number(m[1].replace(",", "."));
  if (count <= 0 || count > 1000) return null;
  const word = m[2].toLowerCase();
  const unit: UnitKey = /^(ломт|slice)/.test(word) ? "slice" : /^(порц|serving)/.test(word) ? "serving"
    : /^(уп|пачк|pack)/.test(word) ? "pack" : /^(скуп|scoop)/.test(word) ? "scoop" : "piece";
  return { count, unit };
}

export function unitNutrition(item: MealItem): UnitNutrition | null {
  if (item.per_unit !== undefined) return item.per_unit;
  // Older per-unit entries use 100 internal grams for a unit of unknown weight.
  return item.unit_grams_known === false && item.unit ? { unit: item.unit, values: item.per100 } : null;
}
export function entryUnits(item: MealItem): Unit[] {
  const known = item.units ?? [];
  return item.count && item.unit && item.unit_grams_known !== false && !item.grams_estimated
    ? mergeUnits([{ key: item.unit, grams: item.grams / item.count }], known) : known;
}
export const unitWeight = (item: MealItem, unit: UnitKey) => findUnit(unit, entryUnits(item))?.grams ?? null;
const sameUnit = (a: UnitKey, b: UnitKey) => a === b || (a === "piece" && b === "slice") || (a === "slice" && b === "piece");

export function valuesIn(item: MealItem, basis: MacroBasis, unit: UnitKey): Nutrients | null {
  const perUnit = unitNutrition(item);
  if (basis === "per100") return item.unit_grams_known === false ? null : item.per100;
  if (perUnit && sameUnit(perUnit.unit, unit)) return perUnit.values;
  const grams = unitWeight(item, unit);
  return grams ? scale(item.per100, grams) : null;
}

/** A unit's weight and nutrition basis are independent. Grams entered by the user stay anchored. */
export function withUnitWeight(item: MealItem, unit: UnitKey, grams: number): MealItem {
  const perUnit = unitNutrition(item);
  const next = { ...item, units: mergeUnits(entryUnits(item), [{ key: unit, grams }]), per_unit: perUnit };
  if (perUnit && sameUnit(perUnit.unit, unit)) next.per100 = scale(perUnit.values, 10000 / grams);
  if (item.count && item.unit && findUnit(item.unit, [{ key: unit, grams }])) {
    next.grams = item.count * grams; next.grams_estimated = false; next.unit_grams_known = true;
  }
  return next;
}

export function withQuantity(item: MealItem, quantity: Quantity): MealItem | null {
  if ("grams" in quantity) {
    if (item.unit_grams_known === false) return null;
    return { ...item, grams: quantity.grams, count: null, unit: null, measure: quantity.measure,
      grams_estimated: false, unit_grams_known: true, units: entryUnits(item), per_unit: unitNutrition(item) };
  }
  const grams = unitWeight(item, quantity.unit), perUnit = unitNutrition(item);
  if (!grams && !(perUnit && sameUnit(perUnit.unit, quantity.unit))) return null;
  return { ...item, count: quantity.count, unit: quantity.unit, grams: quantity.count * (grams ?? 100),
    per100: grams ? item.per100 : perUnit!.values, measure: undefined, grams_estimated: false,
    unit_grams_known: grams !== null, units: entryUnits(item), per_unit: perUnit };
}

/** Returns null when a real unit weight is needed to preserve unspecified fields or convert the entry. */
export function withMacros(item: MealItem, patch: MacroPatch, basis: MacroBasis, unit: UnitKey): MealItem | null {
  const base = valuesIn(item, basis, unit);
  if (!base && MACROS.some((key) => patch[key] === undefined)) return null;
  const values = { ...(base ?? { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 }), ...patch };
  const grams = unitWeight(item, unit);
  if (basis === "per100" && item.unit_grams_known === false) return null;
  if (basis === "per_unit" && !grams && !(item.count && item.unit && sameUnit(item.unit, unit))) return null;
  const per100 = basis === "per100" ? values : grams ? scale(values, 10000 / grams) : values;
  const full = MACROS.every((key) => patch[key] !== undefined);
  return { ...item, per100, per_unit: basis === "per_unit" ? { unit, values } : null, units: entryUnits(item),
    ...(basis === "per_unit" && !grams ? { grams: item.count! * 100, unit_grams_known: false } : {}),
    match: "manual", approx: full ? undefined : item.approx || item.match === "estimate" || item.match === "none" || undefined };
}
