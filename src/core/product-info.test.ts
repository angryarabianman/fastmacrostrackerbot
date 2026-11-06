// What the label reader keeps from a model answer: only numbers that are written in the text.
import { describe, expect, test } from "bun:test";
import type { LlmClient } from "./llm";
import { numbersIn, parseProductInfo } from "./product-info";

const NULLS = {
  name: null, name_en: null, basis: null, kcal: null, protein: null, fat: null, carbs: null,
  unit_key: null, unit_grams: null, typical_unit_grams: null, state: null,
};

/** A model that answers with `answer` whatever it is asked. */
const model = (answer: Record<string, unknown>): LlmClient => ({
  model: "fake",
  async json<T>() {
    return { data: { ...NULLS, ...answer } as T, usage: { step: "parse", promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 } };
  },
});

describe("label reader", () => {
  test("numbers in casual text", () => {
    expect(numbersIn("120 кал 20 белка жиру 5,5 и углеводу 3")).toEqual([120, 20, 5.5, 3]);
    expect(numbersIn("1 200 ккал")).toEqual([1200]);
  });

  test("a made-up piece weight is dropped (the «яйцко 6 белкоу» case)", async () => {
    const { info } = await parseProductInfo(model({ name: "Яйцо", unit_key: "piece", unit_grams: 60 }), "яйцко 6 белкоу", "Яйцо");
    expect(info.unit).toBeNull();
    expect(info.basis).toBeNull();
  });

  test("a made-up nutrient value is dropped, written ones are kept", async () => {
    const { info } = await parseProductInfo(model({ basis: "per100", kcal: 120, protein: 20, fat: 5 }), "120 ккал Б 20");
    expect(info).toMatchObject({ kcal: 120, protein: 20, fat: null });
  });

  test("a weight written in kg is kept", async () => {
    const { info } = await parseProductInfo(model({ unit_key: "pack", unit_grams: 500 }), "пачка 0,5 кг");
    expect(info.unit).toEqual({ key: "pack", grams: 500 });
  });

  test("kcal converted from kJ is kept", async () => {
    const { info } = await parseProductInfo(model({ basis: "per100", kcal: 119.5, protein: 5 }), "500 кДж, белок 5 г");
    expect(info).toMatchObject({ kcal: 119.5, protein: 5 });
  });

  test("values per piece without a weight keep the unit and the model's typical weight", async () => {
    const { info } = await parseProductInfo(
      model({ basis: "per_unit", protein: 6, unit_key: "piece", typical_unit_grams: 50 }), "яйцо 6 белка", "Яйцо",
    );
    expect(info).toMatchObject({ basis: "per_unit", protein: 6, unit: { key: "piece", grams: null }, typical_unit_grams: 50 });
  });

  test("a unit without a weight and without values per unit means nothing", async () => {
    const { info } = await parseProductInfo(model({ unit_key: "piece" }), "яйцо", "Яйцо");
    expect(info.unit).toBeNull();
  });
});
