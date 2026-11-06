import { describe, expect, test } from "bun:test";
import {
  applyFactor, completeNutrients, cookedFactor, gramsFor, infoToProduct, mergeUnits, needsCookedConversion, unitForEntry,
  type ProductInfo, recipeNutrition,
} from "./products";

const cottage = { kcal: 98, protein: 11.1, fat: 4.3, carbs: 3.4, fiber: 0 }; // generic cottage cheese, per 100 g
const info = (p: Partial<ProductInfo>): ProductInfo => ({
  name: null, name_en: null, basis: "per100", kcal: null, protein: null, fat: null, carbs: null, unit: null, state: null, ...p,
});

describe("filling in label values", () => {
  test("all four given: kept as they are", () => {
    const r = completeNutrients({ kcal: 120, protein: 20, fat: 5, carbs: 3 }, cottage);
    expect(r.per100).toMatchObject({ kcal: 120, protein: 20, fat: 5, carbs: 3 });
    expect(r.estimated).toBe(false);
  });

  test("three given: the fourth follows from 4/4/9 exactly, not from the base", () => {
    expect(completeNutrients({ kcal: 121, protein: 18, fat: 5 }, cottage).per100.carbs).toBe(1); // (121 − 72 − 45) / 4
    expect(completeNutrients({ protein: 18, fat: 5, carbs: 3 }, cottage).per100.kcal).toBe(129); // 72 + 12 + 45
    expect(completeNutrients({ kcal: 121, protein: 18, carbs: 1 }, cottage).per100.fat).toBe(5);
    expect(completeNutrients({ kcal: 121, fat: 5, carbs: 1 }, cottage).per100.protein).toBe(18);
    expect(completeNutrients({ kcal: 121, protein: 18, fat: 5 }, cottage).estimated).toBe(false);
  });

  test("only kcal and protein: the rest is split like in the base food and marked as estimated", () => {
    const r = completeNutrients({ kcal: 120, protein: 20 }, cottage);
    expect(r.per100.kcal).toBe(120);
    expect(r.per100.protein).toBe(20);
    // 40 kcal left; cottage cheese energy outside protein is ≈74% fat, ≈26% carbs
    expect(r.per100.fat).toBeCloseTo(3.3, 1);
    expect(r.per100.carbs).toBeCloseTo(2.6, 1);
    expect(r.estimated).toBe(true);
  });

  test("only protein: calories from the base food, raised if the protein alone holds more", () => {
    expect(completeNutrients({ protein: 30 }, cottage).per100.kcal).toBe(120); // 4 × 30 > 98
    expect(completeNutrients({ protein: 5 }, cottage).per100.kcal).toBe(98);
  });

  test("no base food: the unknown rest goes to carbs", () => {
    const r = completeNutrients({ kcal: 200, protein: 10 }, null);
    expect(r.per100).toMatchObject({ protein: 10, fat: 0, carbs: 40 });
  });

  test("numbers that do not add up are flagged (typo on the label)", () => {
    expect(completeNutrients({ kcal: 120, protein: 20, fat: 5, carbs: 30 }, cottage).mismatch).toBe(true);
    expect(completeNutrients({ kcal: 120, protein: 20, fat: 5, carbs: 3 }, cottage).mismatch).toBe(false);
  });
});

describe("label to product", () => {
  test("per 100 g with a pack weight", () => {
    const p = infoToProduct(info({ kcal: 120, protein: 20, fat: 5, carbs: 3, unit: { key: "pack", grams: 180 } }), cottage);
    expect(p.per100?.protein).toBe(20);
    expect(p.units).toEqual([{ key: "pack", grams: 180 }]);
    expect(p.state).toBe("dry"); // label values are for the product as sold
  });

  test("per unit with its weight: a 40 g bar of 210 kcal is 525 kcal per 100 g", () => {
    const p = infoToProduct(info({ basis: "per_unit", kcal: 210, protein: 20, fat: 8, carbs: 15, unit: { key: "piece", grams: 40 } }), null);
    expect(p.per100).toMatchObject({ kcal: 525, protein: 50, fat: 20, carbs: 37.5 });
    expect(p.units).toEqual([{ key: "piece", grams: 40 }]);
  });

  test("per unit without a weight: one unit counts as 100 g so pieces still multiply", () => {
    const p = infoToProduct(info({ basis: "per_unit", kcal: 210, protein: 20, fat: 8, carbs: 15, unit: { key: "piece", grams: null } }), null);
    expect(p.per100?.kcal).toBe(210);
    expect(p.units).toEqual([{ key: "piece", grams: null }]);
    expect(gramsFor(2, "piece", p.units)).toBe(200);
  });

  test("values per piece without a written weight use the given piece weight, marked approximate", () => {
    // «яйцо 6 белка» on an entry of 2 eggs · 120 g → 60 g a piece → 10 g protein per 100 g
    const p = infoToProduct(info({ basis: "per_unit", protein: 6, unit: { key: "piece", grams: null } }), { kcal: 143, protein: 12.6, fat: 9.5, carbs: 0.7, fiber: 0 }, 60);
    expect(p.per100?.protein).toBe(10);
    expect(p.units).toEqual([{ key: "piece", grams: 60 }]);
    expect(p.estimated).toBe(true);
  });

  test("only a piece weight (eggs): no own values, nutrition stays with the base food", () => {
    const p = infoToProduct(info({ basis: null, unit: { key: "piece", grams: 60 } }), null);
    expect(p.per100).toBeNull();
    expect(p.units).toEqual([{ key: "piece", grams: 60 }]);
  });

  test("a later message adds or replaces units by kind", () => {
    expect(mergeUnits([{ key: "pack", grams: 180 }], [{ key: "piece", grams: 60 }, { key: "pack", grams: 200 }])).toEqual([
      { key: "pack", grams: 200 },
      { key: "piece", grams: 60 },
    ]);
  });
});

describe("amounts", () => {
  const units = [{ key: "piece" as const, grams: 60 }, { key: "pack" as const, grams: 180 }];
  test("pieces and packs", () => {
    expect(gramsFor(2, "piece", units)).toBe(120);
    expect(gramsFor(0.5, "pack", units)).toBe(90);
    expect(gramsFor(1, "scoop", units)).toBeNull(); // unknown unit: keep the model's estimate
  });
  test("a slice and a piece stand in for each other; a pack and a scoop do not", () => {
    expect(gramsFor(4, "slice", [{ key: "piece", grams: 23 }])).toBe(92); // saved as «1 шт», eaten as «4 ломтика»
    expect(gramsFor(2, "piece", [{ key: "slice", grams: 23 }])).toBe(46);
    expect(gramsFor(2, "slice", [{ key: "slice", grams: 25 }, { key: "piece", grams: 400 }])).toBe(50); // exact wins
    expect(gramsFor(1, "slice", [{ key: "pack", grams: 500 }])).toBeNull();
    expect(gramsFor(1, "slice", [{ key: "serving", grams: 450 }])).toBeNull(); // a slice of a dish is not a serving
  });
  test("a dish is counted in servings", () => {
    expect(gramsFor(1, "serving", [{ key: "serving", grams: 450 }])).toBe(450);
    expect(gramsFor(1, null, [{ key: "serving", grams: 450 }])).toBe(450); // "мой коктейль" = one serving
  });
  test("«1 шт = 23 г» typed for «4 ломтика» is the weight of one slice; a pack stays a pack", () => {
    expect(unitForEntry({ key: "piece", grams: 23 }, "slice")).toEqual({ key: "slice", grams: 23 });
    expect(unitForEntry({ key: "piece", grams: 30 }, "scoop")).toEqual({ key: "scoop", grams: 30 });
    expect(unitForEntry({ key: "pack", grams: 500 }, "slice")).toEqual({ key: "pack", grams: 500 });
    expect(unitForEntry({ key: "piece", grams: 60 }, "pack")).toEqual({ key: "piece", grams: 60 });
    expect(unitForEntry({ key: "piece", grams: 60 }, null)).toEqual({ key: "piece", grams: 60 });
  });
});

describe("cooked vs dry", () => {
  const pastaDry = { kcal: 371, protein: 13, fat: 1.5, carbs: 71, fiber: 3 };
  const pastaCooked = { kcal: 158, protein: 5.8, fat: 0.9, carbs: 31, fiber: 1.8 };

  test("conversion only when the label is dry/raw and the food was eaten cooked", () => {
    expect(needsCookedConversion("dry", "boiled")).toBe(true);
    expect(needsCookedConversion("raw", "fried")).toBe(true);
    expect(needsCookedConversion("dry", "dry")).toBe(false);
    expect(needsCookedConversion("dry", "unknown")).toBe(false);
    expect(needsCookedConversion("as_is", "cooked")).toBe(false);
  });

  test("brand pasta label scaled by the generic dry→cooked ratio", () => {
    const f = cookedFactor(pastaDry, pastaCooked)!;
    expect(f).toBeCloseTo(0.426, 2);
    expect(applyFactor({ kcal: 350, protein: 12, fat: 1.5, carbs: 70, fiber: 3 }, f).kcal).toBeCloseTo(149, 0);
  });

  test("insane ratios are rejected", () => {
    expect(cookedFactor(pastaDry, { ...pastaCooked, kcal: 5 })).toBeNull();
    expect(cookedFactor({ ...pastaDry, kcal: 0 }, pastaCooked)).toBeNull();
  });
});

describe("dishes", () => {
  const whey = { kcal: 380, protein: 75, fat: 5, carbs: 8, fiber: 0 };
  const milk = { kcal: 50, protein: 3.3, fat: 2, carbs: 4.8, fiber: 0 };
  const banana = { kcal: 89, protein: 1.1, fat: 0.3, carbs: 20, fiber: 2.6 };
  const shake = [
    { label: "Протеин", grams: 30, per100: whey },
    { label: "Молоко", grams: 300, per100: milk },
    { label: "Банан", grams: 120, per100: banana },
  ];

  test("a shake: one serving is the sum of its ingredients", () => {
    const r = recipeNutrition(shake, null);
    expect(r.totalGrams).toBe(450);
    expect(Math.round((r.per100.kcal * r.totalGrams) / 100)) .toBe(371); // 114 + 150 + 107
  });

  test("a pot of soup weighed after cooking: per 100 g uses the cooked weight", () => {
    const soup = [{ label: "Свёкла", grams: 500, per100: { kcal: 43, protein: 1.6, fat: 0.2, carbs: 7, fiber: 2.8 } }];
    const r = recipeNutrition(soup, 2000);
    expect(r.totalGrams).toBe(2000);
    expect(r.per100.kcal).toBeCloseTo(10.8, 1); // 215 kcal over 2 kg
  });
});
