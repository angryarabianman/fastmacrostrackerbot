import { expect, test } from "bun:test";
import { mergeRetyped } from "./edits";
import type { MealItem } from "./store";

const item = (label: string, name_en: string, grams: number, extra: Partial<MealItem> = {}): MealItem => ({
  label, parsed_label: label, name_en, state: "unknown", food_id: null, food_name: null, match: "db", grams, grams_estimated: false,
  per100: { kcal: 100, protein: 1, fat: 1, carbs: 1, fiber: 0 }, count: null, unit: null, unit_grams_known: true, product_id: null, ...extra,
});

test("a retyped meal replaces the foods it names and adds the new ones", () => {
  const old = [item("Бульдаг", "bulgur", 130, { product_id: 13 }), item("Креветки", "shrimp", 100, { product_id: 14 }), item("Молоко", "milk", 50)];
  const { items, positions } = mergeRetyped(old, [
    item("Бульдаг", "bulgur", 130, { product_id: 13 }),
    item("Креветки, сырые", "shrimp", 120),
    item("Сыр", "cheese", 40),
  ]);
  expect(items.map((i) => `${i.label} ${i.grams}`)).toEqual(["Бульдаг 130", "Креветки, сырые 120", "Молоко 50", "Сыр 40"]);
  expect(positions).toEqual([0, 1, 3]);
});

test("one food typed alone is added; typed without weight it keeps the old one", () => {
  const old = [item("Курица", "chicken breast", 200)];
  expect(mergeRetyped(old, [item("Сыр", "cheese", 40)]).items.map((i) => i.label)).toEqual(["Курица", "Сыр"]);
  expect(mergeRetyped(old, [item("Курица", "chicken breast", 150, { grams_estimated: true })]).items[0].grams).toBe(200);
});
