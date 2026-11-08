import { expect, test } from "bun:test";
import { addItems, changeItem, inputAmount, itemAt, leaves, scaleItem } from "./meal-items";
import { mealTotal, type MealItem } from "./store";
const item = (label: string, grams: number): MealItem => ({ label, name_en: label, state: "unknown", food_id: null, food_name: null,
  match: "manual", grams, grams_estimated: false, per100: { kcal: 100, protein: 10, fat: 2, carbs: 5, fiber: 1 } });

test("quantities accept decimals and kilograms, reject signs, infinity and food descriptions", () => {
  expect(inputAmount("0,2 кг", true)).toBe(200); expect(inputAmount("1.5 servings", false)).toBe(1.5);
  for (const v of ["-1", "+200", "Infinity", "NaN", "0", "200 300", "творог 200г"]) expect(inputAmount(v, true)).toBeNull();
});
test("changing one ingredient preserves cooked yield, the other foods and historical rounding", () => {
  const a = item("Rice", 100), b = item("Chicken", 100);
  const parent = { ...item("Dish", 400), count: 1, unit: "serving" as const, per100: { ...a.per100, kcal: 50.1 }, components: [a, b] };
  const result = changeItem([parent], "0.0", { ...a, grams: 200 });
  expect(result[0].grams).toBe(600); expect(result[0].components![1]).toEqual(b);
  expect(mealTotal(result).kcal).toBe(300); expect(parent.components[0].grams).toBe(100);
  const added = addItems([parent], [item("Sauce", 50)]);
  expect(added[0].grams).toBe(500); expect(mealTotal(added).kcal).toBe(250);
});
test("nested paths identify leaves; scaling quantities scales every ingredient", () => {
  const parent = { ...item("Dish", 200), components: [item("One", 100), item("Two", 100)], count: 1 };
  expect(leaves([parent]).map((x) => x.path)).toEqual(["0.0", "0.1"]);
  expect(itemAt([parent], "0.1")?.label).toBe("Two"); expect(itemAt([parent], "0.-1")).toBeUndefined();
  expect(scaleItem(parent, .5).components!.map((x) => x.grams)).toEqual([50, 50]);
  expect(changeItem([parent], "0.0", null)[0].components).toHaveLength(1);
  expect(changeItem([{ ...parent, components: [item("Only", 200)] }], "0.0", null)).toEqual([]);
});
