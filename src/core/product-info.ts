import type { LlmClient } from "./llm";
import { type LabelState, type ProductInfo, UNIT_KEYS, type UnitKey } from "./products";
import { PRODUCT_SCHEMA, PRODUCT_SYSTEM } from "./prompts";
import type { Usage } from "./types";

interface Raw {
  name: string | null;
  name_en: string | null;
  basis: "per100" | "per_unit" | null;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  unit_key: string | null;
  unit_grams: number | null;
  typical_unit_grams: number | null;
  state: string | null;
}

/** Every number written in the text: "11,1" → 11.1, "1 200" → 1200. */
export function numbersIn(text: string): number[] {
  return (text.replace(/(\d)[\s\u00a0](?=\d{3}\b)/g, "$1").match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(",", ".")));
}

const num = (x: unknown, max: number) => {
  const n = Number(x);
  return x != null && Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

/**
 * Free text about the user's own product ("в 100 г: 120 ккал Б 20 Ж 5 У 3", "1 шт = 60 г", "пачка 180 г") → fields.
 * `forLabel` is the product the text is about, when it comes from editing an item of a meal; `countedIn` is the unit
 * that item is counted in, so the model can tell that «1 шт = 23 г» about «4 ломтика» is the weight of a slice.
 */
export async function parseProductInfo(
  llm: LlmClient, text: string, forLabel?: string, countedIn?: UnitKey | null,
): Promise<{ info: ProductInfo; usage: Usage }> {
  const about = forLabel ? `for: ${forLabel}\n${countedIn ? `counted in: ${countedIn}\n` : ""}` : "";
  const r = await llm.json<Raw>({
    step: "parse",
    system: PRODUCT_SYSTEM,
    user: about + text,
    schemaName: "product",
    schema: PRODUCT_SCHEMA,
    maxTokens: 300,
  });
  const d = { ...(r.data ?? ({} as Raw)) };
  // the model must only copy numbers from the text; anything else is made up and dropped
  const written = numbersIn(text);
  const isWritten = (v: number | null) => v === null || written.some((w) => Math.abs(w - v) < 0.051);
  const fromKj = /кдж|kj/i.test(text);
  if (!fromKj && !isWritten(d.kcal)) d.kcal = null;
  for (const k of ["protein", "fat", "carbs"] as const) if (!isWritten(d[k])) d[k] = null;
  // a weight may be written in kg ("пачка 0,5 кг" → 500 g)
  if (d.unit_grams !== null && !isWritten(d.unit_grams) && !isWritten(d.unit_grams / 1000)) d.unit_grams = null;
  const unitKey = UNIT_KEYS.includes(d.unit_key as UnitKey) ? (d.unit_key as UnitKey) : null;
  const unitGrams = num(d.unit_grams, 5000);
  const values = { kcal: num(d.kcal, 950), protein: num(d.protein, 100), fat: num(d.fat, 100), carbs: num(d.carbs, 100) };
  const anyValue = Object.values(values).some((v) => v !== null);
  const info: ProductInfo = {
    name: typeof d.name === "string" && d.name.trim() ? d.name.trim() : null,
    name_en: typeof d.name_en === "string" && d.name_en.trim() ? d.name_en.trim() : null,
    // per unit values can exceed 100 g of macros (a big bar), so only per-100 values are capped above
    basis: anyValue ? (d.basis === "per_unit" ? "per_unit" : "per100") : null,
    ...(d.basis === "per_unit"
      ? { kcal: num(d.kcal, 5000), protein: num(d.protein, 500), fat: num(d.fat, 500), carbs: num(d.carbs, 500) }
      : values),
    // a unit without a weight only means something for values per unit ("батончик 210 ккал")
    unit: unitKey && ((unitGrams && unitGrams > 0) || (anyValue && d.basis === "per_unit"))
      ? { key: unitKey, grams: unitGrams && unitGrams > 0 ? unitGrams : null }
      : null,
    state: (["dry", "raw", "as_is"] as LabelState[]).includes(d.state as LabelState) ? (d.state as LabelState) : null,
    typical_unit_grams: d.basis === "per_unit" ? num(d.typical_unit_grams, 2000) : null,
  };
  return { info, usage: r.usage };
}
