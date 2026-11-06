// Checks the label reader (parseProductInfo) on casual phrases. Free on a :free model.
//   bun eval/product-run.ts            free model; another one: --paid --model <spec> (ask first)
import { join } from "node:path";
import { openRouterChain } from "../src/core/llm";
import { evalArgs, modelSpecs } from "./args";
import { parseProductInfo } from "../src/core/product-info";
import type { UnitKey } from "../src/core/products";

const [spec] = modelSpecs(evalArgs([]));
const llm = openRouterChain({ apiKey: process.env.OPENROUTER_API_KEY!, specs: spec, timeoutMs: 60_000 });
type Want = Partial<Record<"basis" | "kcal" | "protein" | "fat" | "carbs" | "unitKey" | "unitGrams" | "state" | "unit", unknown>>;
const cases: { id: string; for?: string; counted?: UnitKey; text: string; want: Want }[] = await Bun.file(join(import.meta.dir, "product-cases.json")).json();

let passed = 0;
for (const c of cases) {
  const { info } = await parseProductInfo(llm, c.text, c.for, c.counted);
  const got: Record<string, unknown> = {
    basis: info.basis, kcal: info.kcal, protein: info.protein, fat: info.fat, carbs: info.carbs,
    unitKey: info.unit?.key ?? null, unitGrams: info.unit?.grams ?? null, state: info.state, unit: info.unit,
  };
  const bad = Object.entries(c.want).filter(([k, v]) =>
    typeof v === "number" && typeof got[k] === "number" ? Math.abs((got[k] as number) - v) > 0.6 : JSON.stringify(got[k]) !== JSON.stringify(v));
  if (!bad.length) passed++;
  console.log(`${bad.length ? "✗" : "✓"} ${c.id}${bad.length ? `: ${bad.map(([k, v]) => `${k}=${JSON.stringify(got[k])} want ${JSON.stringify(v)}`).join(", ")}` : ""}`);
}
console.log(`\n${passed}/${cases.length} passed on ${spec}`);
