import { expect, test } from "bun:test";
import cases from "../../eval/editor-cases.json";
import { entryUnits, isMacroSequence, macroInput, parseMacroInput, quantityInput, unitNutrition, withMacros, withQuantity, withUnitWeight, type MacroBasis } from "./entry-values";
import { itemTotal, type MealItem } from "./store";
const shrimp = (): MealItem => ({ label: "Креветки", name_en: "shrimp", state: "raw", food_id: null, food_name: null,
  match: "db", grams: 150, grams_estimated: false, per100: { kcal: 77, protein: 17.6, fat: 0.7, carbs: 0, fiber: 0 } });

for (const c of cases) test(`editor phrase: ${c.id}`, () => expect(macroInput(c.text, c.basis as MacroBasis)).toEqual(c.want));

test("partial macros preserve every omitted field, including explicit zeroes", () => {
  const i = shrimp(); const result = withMacros(i, macroInput("90 ккал Б 20", "per100")!, "per100", "piece")!;
  expect(result.per100).toEqual({ ...i.per100, kcal: 90, protein: 20 }); expect(itemTotal(result)).toEqual({ kcal: 135, protein: 30, fat: 1, carbs: 0, fiber: 0 });
  expect(macroInput("ж 0", "per100")).toEqual({ fat: 0 });
  expect(macroInput("Б: 20,5; Ж: 1,2", "per100")).toEqual({ protein: 20.5, fat: 1.2 });
});
test("positional macros preserve trailing and explicitly skipped values", () => {
  for (const text of ["90 — 1 0", "90 - 1 0", "90 – 1 0", "90/—/1/0", "90;—;1;0"]) {
    const patch = macroInput(text, "per100")!;
    expect(patch).toEqual({ kcal: 90, fat: 1, carbs: 0 });
    expect(withMacros(shrimp(), patch, "per100", "piece")!.per100).toEqual({ ...shrimp().per100, kcal: 90, fat: 1 });
  }
  expect(macroInput("— 20", "per100")).toEqual({ protein: 20 });
  expect(macroInput("90 — — 0", "per100")).toEqual({ kcal: 90, carbs: 0 });
  expect(macroInput("90,5 20,2", "per100")).toEqual({ kcal: 90.5, protein: 20.2 });
  expect(macroInput("0", "per100")).toEqual({ kcal: 0 });
  expect(macroInput("0 0", "per100")).toEqual({ kcal: 0, protein: 0 });
});
test("empty, duplicate, mixed, negative and out-of-range macro fields are rejected", () => {
  for (const t of ["", "-90 20 1 0", "90 -20", "90 —1", "90 20 1 0 5", "90 — — — 1", "90 — 101", "951", "90 101", "ккал 90 ккал 100", "1000 ккал", "Б 101", "На 1 шт. 90 20 1 0", "90 ккал банан", "NaN", "Infinity"])
    expect(macroInput(t, "per100")).toBeNull();
  expect(macroInput("На 100 г: 90 ккал Б 20", "per100")).toEqual({ kcal: 90, protein: 20 });
  expect(macroInput("90/20/1/0", "per100")).toEqual({ kcal: 90, protein: 20, fat: 1, carbs: 0 });
});
test("skipping every macro is valid and distinguishable from invalid input", () => {
  for (const text of ["-", "- - - -", "— — — —", "– – – –", "-/-/-/-"]) expect(macroInput(text, "per100")).toEqual({});
  expect(macroInput("", "per100")).toBeNull();
});
test("macro errors explain the actual invalid field or input", () => {
  expect(parseMacroInput("90 20 1 0 5", "per100")).toEqual({ error: "tooMany" });
  expect(parseMacroInput("90 -20", "per100")).toEqual({ error: "negative" });
  expect(parseMacroInput("Б 20 Б 21", "per100")).toEqual({ error: "duplicate" });
  expect(parseMacroInput("90 101", "per100")).toEqual({ error: "range", field: "protein", max: 100 });
  expect(parseMacroInput("5001", "per_unit")).toEqual({ error: "range", field: "kcal", max: 5000 });
  expect(parseMacroInput("1шт = 30г, кбжу 90 20 1 0", "per100")).toEqual({ error: "mixedUnits" });
  expect(parseMacroInput("не знаю", "per100")).toEqual({ error: "format" });
});
test("orphan macro sequences can be handled without intercepting food or body weight", () => {
  for (const text of ["- - - -", "90 - - -", "90 20", "90 20 1 0 5", "90 -20"]) expect(isMacroSequence(text)).toBe(true);
  for (const text of ["90", "200 г", "90 кг", "гречка 200 г", "сыр 40 г", "/today", ""]) expect(isMacroSequence(text)).toBe(false);
});
test("quantity input uses explicit count units and defaults bare numbers to grams", () => {
  expect(quantityInput("150")).toEqual({ grams: 150 }); expect(quantityInput("0,15 кг")).toEqual({ grams: 150 });
  expect(quantityInput("5 шт.")).toEqual({ count: 5, unit: "piece" }); expect(quantityInput("2 slices")).toEqual({ count: 2, unit: "slice" });
  expect(quantityInput("300 мл")).toEqual({ grams: 300, measure: "ml" });
  for (const s of ["творог 200 г", "1 шт = 30г", "0", "-2 шт", "10001 г", "1001 шт"]) expect(quantityInput(s)).toBeNull();
});
test("unit weight never changes the per-100-g basis or a quantity anchored in grams", () => {
  const i = withMacros(shrimp(), { kcal: 90, protein: 20 }, "per100", "piece")!;
  const known = withUnitWeight(i, "piece", 30); expect(known.grams).toBe(150); expect(known.per100).toEqual(i.per100);
  expect(itemTotal(known).kcal).toBe(135);
  const counted = withQuantity(known, { count: 5, unit: "piece" })!; expect(counted.grams).toBe(150); expect(itemTotal(counted).kcal).toBe(135);
  const corrected = withUnitWeight(counted, "piece", 40); expect(corrected.grams).toBe(200); expect(itemTotal(corrected).kcal).toBe(180);
});
test("per-unit label values stay fixed when the unit weight changes", () => {
  const i = withUnitWeight(shrimp(), "piece", 30);
  const result = withMacros(i, { kcal: 90, protein: 20, fat: 1, carbs: 0 }, "per_unit", "piece")!;
  expect(itemTotal(result).kcal).toBe(450); expect(itemTotal(result).protein).toBe(100);
  const corrected = withUnitWeight(result, "piece", 50); expect(corrected.grams).toBe(150); expect(itemTotal(corrected).kcal).toBe(270);
  const counted = withQuantity(result, { count: 5, unit: "piece" })!;
  expect(itemTotal(withUnitWeight(counted, "piece", 50)).kcal).toBe(450);
});
test("counts with per-100-g nutrition require a known unit weight instead of an estimate", () => {
  expect(withQuantity(shrimp(), { count: 5, unit: "piece" })).toBeNull();
  expect(withMacros(shrimp(), { kcal: 90 }, "per_unit", "piece")).toBeNull();
  const estimated = { ...shrimp(), count: 5, unit: "piece" as const, grams_estimated: true };
  expect(entryUnits(estimated)).toEqual([]);
});
test("legacy per-unit entries with unknown grams preserve their nutrition when weighed", () => {
  const old = { ...shrimp(), count: 2, unit: "piece" as const, grams: 200, unit_grams_known: false };
  expect(unitNutrition(old)?.values).toEqual(old.per100);
  expect(withQuantity(old, { grams: 150 })).toBeNull();
  const corrected = withUnitWeight(old, "piece", 30);
  expect(corrected.grams).toBe(60); expect(itemTotal(corrected)).toEqual(itemTotal(old));
  expect(withMacros(old, { kcal: 90 }, "per100", "piece")).toBeNull();
  const perUnit = withMacros(old, { kcal: 90 }, "per_unit", "piece")!; expect(itemTotal(perUnit).kcal).toBe(180);
});
