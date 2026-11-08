// Does the model recognise a user's saved products and dishes despite typos and other wording — and leave other
// foods alone? Free by default: bun eval/saved-run.ts; another model: --paid --model <spec> (ask first)
// A want of "=my:5" means the whole message must be that one saved item; "!my:5" means it must not be used.
import { openRouterChain } from "../src/core/llm";
import { evalArgs, modelSpecs } from "./args";
import { recognize } from "../src/core/recognize";
import type { PersonalFood } from "../src/core/types";
import { sqliteFoodRepo } from "../src/local/sqlite-repo";

const [spec] = modelSpecs(evalArgs([]));
const llm = openRouterChain({ apiKey: process.env.OPENROUTER_API_KEY!, specs: spec, timeoutMs: 60_000 });

const n = (kcal: number, protein: number, fat: number, carbs: number) => ({ kcal, protein, fat, carbs, fiber: 0 });
const saved: PersonalFood[] = [
  { id: "my:1", product_id: 1, name: "Мой коктейль", name_en: "my protein shake", kind: "recipe", per100: n(85, 9, 2, 8), fallback_per100: null, units: [{ key: "serving", grams: 450 }], state: "as_is", estimated: false },
  { id: "my:2", product_id: 2, name: "Творог Простоквашино 5%", name_en: "cottage cheese 5%", kind: "food", per100: n(121, 18, 5, 1), fallback_per100: null, units: [{ key: "pack", grams: 180 }], state: "as_is", estimated: false },
  { id: "my:3", product_id: 3, name: "Яйцо", name_en: "egg", kind: "food", per100: null, fallback_per100: n(143, 12.6, 9.5, 0.7), units: [{ key: "piece", grams: 60 }], state: "as_is", estimated: false },
  { id: "my:4", product_id: 4, name: "Макароны Barilla", name_en: "pasta", kind: "food", per100: n(350, 12, 1.5, 70), fallback_per100: null, units: [], state: "dry", estimated: false },
  { id: "my:5", product_id: 5, name: "КУРОЧКА МАКАРОНИИ", name_en: "КУРОЧКА МАКАРОНИИ", kind: "recipe", per100: n(147, 12, 2, 20), fallback_per100: null, units: [{ key: "serving", grams: 280 }], state: "as_is", estimated: false },
  { id: "my:6", product_id: 6, name: "Гречка с котлетами", name_en: "Гречка с котлетами", kind: "recipe", per100: n(180, 11, 8, 17), fallback_per100: null, units: [{ key: "serving", grams: 350 }], state: "as_is", estimated: false },
  { id: "my:7", product_id: 7, name: "Креветки", name_en: "shrimp raw", kind: "food", per100: n(69, 16, 0.6, 0), fallback_per100: null, units: [], state: "raw", estimated: false },
];
const cases: [string, string | null][] = [
  // a friend saved «Креветки» from a meal, typed the meal again and got the database shrimp (2026-11-06)
  ["Бульдаг: бульдаг 130, креветки 100 грамм, две ложки кукурузы, шпинат сверху, немного молока, сыр 40 г", "my:7"],
  ["мой кактейль", "my:1"],
  ["мой шейк", "my:1"],
  ["выпил свой коктейль", "my:1"],
  ["творожок 200г", "my:2"],
  ["полпачки творога", "my:2"],
  ["2 яйца", "my:3"],
  ["200г варёных макарон барилла", "my:4"],
  ["творожный сырок", null],
  ["200г гречки", null],
  ["кофе с молоком", null],
  ["200г куриной грудки", null],
  ["протеиновый батончик", null],
  ["куричку мокорони", "=my:5"],
  ["курочка с макаронами", "=my:5"],
  ["2 порции курочки макарони", "=my:5"],
  ["гречу с катлетой", "=my:6"],
  ["200г курицы и 100г гречки", "!my:5"],
  ["курица с рисом", "!my:5"],
];

let passed = 0;
for (const [text, want] of cases) {
  const r = await recognize(text, { llm, foods: sqliteFoodRepo(), personal: { all: async () => saved }, labelLang: "ru" });
  const got = r.items.map((it) => (it.product_id ? `my:${it.product_id}` : null));
  const ok = !want ? got.every((g) => g === null)
    : want.startsWith("=") ? got.length === 1 && got[0] === want.slice(1)
    : want.startsWith("!") ? !got.includes(want.slice(1))
    : got.includes(want);
  if (ok) passed++;
  console.log(`${ok ? "✓" : "✗"} ${text} → ${r.items.map((it) => `${it.food?.name ?? it.match} ${it.total.kcal} ккал`).join(" | ")}`);
}
console.log(`\n${passed}/${cases.length} passed on ${spec}`);
