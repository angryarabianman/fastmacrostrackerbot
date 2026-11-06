// Usage:
//   bun scripts/try.ts "200г сырой курицы + орзо 50г в сыром виде"          (needs OPENROUTER_API_KEY)
//   bun scripts/try.ts --model qwen/qwen3.8-flash "…"
//   bun scripts/try.ts --search "chicken breast raw"                          (DB only, no key)
import { DEFAULT_MODEL, openRouterChain } from "../src/core/llm";
import { recognize } from "../src/core/recognize";
import { sqliteFoodRepo } from "../src/local/sqlite-repo";

const args = process.argv.slice(2);
const foods = sqliteFoodRepo();

if (args[0] === "--search") {
  for (const f of await foods.search(args.slice(1).join(" "), 12)) {
    console.log(`${f.id.padEnd(15)} ${String(f.kcal).padStart(6)} kcal  P${f.protein} F${f.fat} C${f.carbs}  ${f.name}`);
  }
  process.exit(0);
}

let spec = process.env.KBJU_MODEL ?? DEFAULT_MODEL;
const mi = args.indexOf("--model");
if (mi >= 0) {
  spec = args[mi + 1];
  args.splice(mi, 2);
}
const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("Set OPENROUTER_API_KEY first.");
  process.exit(1);
}

const r = await recognize(args.join(" "), { llm: openRouterChain({ apiKey, specs: spec }), foods });
console.log(`intent: ${r.intent}${r.weightKg ? `  weight: ${r.weightKg} kg` : ""}`);
for (const e of r.edits) console.log(`edit: ${JSON.stringify(e)}`);
for (const i of r.items) {
  const g = `${i.parsed.grams_estimated ? "≈" : ""}${i.parsed.grams} g`;
  const src = i.food ? `${i.food.name} [${i.food.id}]` : `(${i.match})`;
  console.log(`  ${i.parsed.original} → ${src} · ${i.parsed.state} · ${g} → ${i.total.kcal} kcal  P${i.total.protein} F${i.total.fat} C${i.total.carbs}`);
}
if (r.items.length) console.log(`total: ${r.total.kcal} kcal  P${r.total.protein} F${r.total.fat} C${r.total.carbs}`);
for (const w of r.warnings) console.log(`warning: ${w}`);
const cost = r.usage.reduce((a, u) => a + u.cost, 0);
console.log(`model ${spec}: ${r.usage.map((u) => `${u.step} ${u.latencyMs}ms`).join(", ")}, $${cost.toFixed(5)}`);
