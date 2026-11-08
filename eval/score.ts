import type { Recognition, RecognizedItem } from "../src/core/types";

export interface ExpectedItem {
  /** every entry must be a substring of the food name; "a|b" means either, "^a" means the name starts with a */
  match: string[];
  grams?: number;
  grams_range?: [number, number];
  /** halloumi, skyr… may be missing from the DB: then the model's own name_en is checked instead */
  allow_estimate?: boolean;
  /** counted amount the parser must report: "2 яйца" → 2 × piece */
  count?: number;
  unit?: string;
  /** true: the parser must copy the user's label values for this food; false: it must not invent any */
  label_text?: boolean;
}

export interface Case {
  id: string;
  text: string;
  /** the entry being fixed after its edit button, as the bot passes it: "Креветки · 100 g" */
  fixing?: string[];
  intent: Recognition["intent"];
  items?: ExpectedItem[];
  edits?: { action: string; target?: string; grams?: number; item?: ExpectedItem }[];
  weight_kg?: number;
  kcal?: [number, number];
  /** save_product / save_recipe: substring of the name, lowercase; "a|b" means either */
  product_name?: string;
  total_grams?: number;
  /** recipe: pieces or servings it makes */
  servings?: number;
  /** how many items there may be: spices folded into one keep a long list short */
  items_count?: [number, number];
  /** only the listed items are checked; other items are fine (a long recipe) */
  allow_extra?: boolean;
}

export interface CaseScore {
  id: string;
  pass: boolean;
  intentOk: boolean;
  itemsExpected: number;
  itemsMatched: number;
  kcalOk: boolean | null;
  failures: string[];
}

export const nameMatches = (name: string, patterns: string[]) => {
  const n = name.toLowerCase();
  return patterns.every((p) => p.split("|").some((alt) => (alt.startsWith("^") ? n.startsWith(alt.slice(1)) : n.includes(alt))));
};

const label = (it: RecognizedItem) => it.food?.name ?? `≈${it.parsed.name_en}`;

function itemFits(it: RecognizedItem, exp: ExpectedItem): boolean {
  if (it.food) return nameMatches(it.food.name, exp.match);
  return Boolean(exp.allow_estimate) && it.match === "estimate" && nameMatches(it.parsed.name_en, exp.match);
}

function gramsFail(it: RecognizedItem, exp: ExpectedItem): string | null {
  const g = it.parsed.grams;
  if (exp.grams !== undefined && Math.abs(g - exp.grams) > Math.max(2, exp.grams * 0.02)) return `grams ${g}, want ${exp.grams}`;
  if (exp.grams_range && (g < exp.grams_range[0] || g > exp.grams_range[1])) return `grams ${g}, want ${exp.grams_range.join("–")}`;
  return null;
}

export function score(c: Case, r: Recognition | null, error?: string): CaseScore {
  const failures: string[] = [];
  const itemsExpected = (c.items?.length ?? 0) + (c.edits?.filter((e) => e.item).length ?? 0);
  if (!r) return { id: c.id, pass: false, intentOk: false, itemsExpected, itemsMatched: 0, kcalOk: c.kcal ? false : null, failures: [`error: ${error}`] };

  const intentOk = r.intent === c.intent;
  if (!intentOk) failures.push(`intent ${r.intent}, want ${c.intent}`);

  if (c.servings !== undefined && r.servings !== c.servings) failures.push(`servings ${r.servings}, want ${c.servings}`);
  if (c.items_count && (r.items.length < c.items_count[0] || r.items.length > c.items_count[1])) {
    failures.push(`${r.items.length} items, want ${c.items_count.join("–")}: ${r.items.map((i) => i.parsed.label).join(", ")}`);
  }

  let itemsMatched = 0;
  const used = new Set<number>();
  for (const exp of c.items ?? []) {
    const idx = r.items.findIndex((it, i) => !used.has(i) && itemFits(it, exp));
    if (idx < 0) {
      failures.push(`no item matching [${exp.match.join(", ")}]; got: ${r.items.map(label).join(" | ") || "nothing"}`);
      continue;
    }
    used.add(idx);
    itemsMatched++;
    const gf = gramsFail(r.items[idx], exp);
    if (gf) failures.push(`${label(r.items[idx])}: ${gf}`);
    const p = r.items[idx].parsed;
    if (exp.count !== undefined && p.count !== exp.count) failures.push(`${label(r.items[idx])}: count ${p.count}, want ${exp.count}`);
    if (exp.unit !== undefined && p.unit !== exp.unit) failures.push(`${label(r.items[idx])}: unit ${p.unit}, want ${exp.unit}`);
    if (exp.label_text !== undefined && Boolean(p.label_text) !== exp.label_text) {
      failures.push(`${label(r.items[idx])}: label_text ${JSON.stringify(p.label_text ?? null)}, want ${exp.label_text ? "the values" : "null"}`);
    }
  }
  if (c.items && !c.allow_extra) {
    r.items.forEach((it, i) => {
      if (!used.has(i) && it.total.kcal > 15) failures.push(`extra item: ${label(it)} (${it.total.kcal} kcal)`);
    });
  }

  for (const exp of c.edits ?? []) {
    const e = r.edits.find(
      (x) =>
        x.action === exp.action &&
        (exp.target === undefined || (x.target ?? "").toLowerCase().includes(exp.target)) &&
        (exp.grams === undefined || x.grams === exp.grams),
    );
    if (!e) {
      failures.push(`no edit ${JSON.stringify(exp)}; got ${JSON.stringify(r.edits)}`);
      continue;
    }
    if (exp.item) {
      const it = e.item_index != null ? r.items[e.item_index] : undefined;
      if (!it || !itemFits(it, exp.item)) failures.push(`edit item: got ${it ? label(it) : "none"}, want [${exp.item.match.join(", ")}]`);
      else {
        itemsMatched++;
        const gf = gramsFail(it, exp.item);
        if (gf) failures.push(`edit item ${label(it)}: ${gf}`);
      }
    }
  }

  if (c.product_name !== undefined && !c.product_name.split("|").some((alt) => (r.productName ?? "").toLowerCase().includes(alt))) {
    failures.push(`product name ${JSON.stringify(r.productName)}, want …${c.product_name}…`);
  }
  if (c.total_grams !== undefined && r.totalGrams !== c.total_grams) failures.push(`total grams ${r.totalGrams}, want ${c.total_grams}`);

  if (c.weight_kg !== undefined && Math.abs((r.weightKg ?? 0) - c.weight_kg) > 0.05) {
    failures.push(`weight ${r.weightKg}, want ${c.weight_kg}`);
  }

  let kcalOk: boolean | null = null;
  if (c.kcal) {
    kcalOk = r.total.kcal >= c.kcal[0] && r.total.kcal <= c.kcal[1];
    if (!kcalOk) failures.push(`kcal ${r.total.kcal}, want ${c.kcal.join("–")}`);
  }

  return { id: c.id, pass: failures.length === 0, intentOk, itemsExpected, itemsMatched, kcalOk, failures };
}
