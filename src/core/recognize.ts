import { type AliasStore, aliasKey, type FoodRepo } from "./food-repo";
import type { LlmClient } from "./llm";
import { isPlausible, rounded, scale, sum, ZERO } from "./nutrition";
import { applyFactor, cookedFactor, findUnit, gramsFor, type LabelState, needsCookedConversion, UNIT_KEYS } from "./products";
import { PARSE_SCHEMA, PARSE_SYSTEM, PICK_SCHEMA, PICK_SYSTEM } from "./prompts";
import { coversWords, coversWordsLoosely, sharesWord } from "./text";
import {
  type Alternative, FOOD_STATES, type Food, type Nutrients, type ParsedItem, type ParseResult, type PersonalFood,
  type PersonalSource, type Recognition, type RecognizedItem, type Usage,
} from "./types";

/** Telegram's own limit is 4096; long texts are pasted recipes. */
export const MAX_INPUT_CHARS = 4000;
/** From this length a message is "long": more output tokens and a longer wait for the model. */
const LONG_INPUT_CHARS = 300;
const LONG_TIMEOUT_MS = 90_000;
const MAX_GRAMS = 5000;
const INTENTS = ["log", "info", "edit_last", "weight", "save_product", "save_recipe", "recipe", "other"];

export interface RecognizeDeps {
  llm: LlmClient;
  foods: FoodRepo;
  aliases?: AliasStore;
  /** the user's own products and dishes; they are offered before database entries and never cached for others */
  personal?: PersonalSource;
  /** language of the display labels; defaults to the language of the message */
  labelLang?: "ru" | "en";
  /** the entry the user is fixing (they pressed its edit button), one line per food: "Креветки, сырые · 100 г" */
  fixing?: string[];
}

const LANG_NAME = { ru: "Russian", en: "English" };

interface Pick {
  index: number;
  food_id: string | null;
  own_id: string | null;
  db_food_id: string | null;
  est_kcal: number | null;
  est_protein: number | null;
  est_fat: number | null;
  est_carbs: number | null;
  est_fiber: number | null;
}

interface Pending {
  index: number;
  item: ParsedItem;
  candidates: Food[];
}

/** How many saved products the model sees at most (most recently used first). */
const MAX_SAVED = 50;

/**
 * Text → intent + per-item nutrition. Two model calls at most:
 * parse (always) and pick (only for items the alias cache did not resolve). Numbers come from the DB
 * or from the user's own products.
 */
export async function recognize(text: string, deps: RecognizeDeps): Promise<Recognition> {
  const usage: Usage[] = [];
  const warnings: string[] = [];

  // the model sees all saved products and decides itself which items they are — no guessing by spelling in code
  const saved = ((await deps.personal?.all()) ?? []).slice(0, MAX_SAVED);

  const input = text.trim().slice(0, MAX_INPUT_CHARS);
  const long = input.length >= LONG_INPUT_CHARS;
  const parsed = await deps.llm.json<ParseResult>({
    step: "parse",
    system: PARSE_SYSTEM + savedDishesNote(saved) + fixingNote(deps.fixing) + (deps.labelLang
      ? `\n\nWrite every "label" and "product_name" in ${LANG_NAME[deps.labelLang]}.`
      : "\n\nWrite every \"label\" and \"product_name\" in the language of the user message."),
    user: input,
    schemaName: "parse",
    schema: PARSE_SCHEMA,
    // about 100 tokens per item; a recipe of 20 ingredients needs ~2500
    maxTokens: long ? Math.min(8000, 1500 + input.length * 3) : 1500,
    ...(long ? { timeoutMs: LONG_TIMEOUT_MS } : {}),
  });
  usage.push(parsed.usage);
  const p = sanitize(parsed.data, warnings);

  const base = {
    intent: p.intent, weightKg: p.weight_kg, edits: p.edits, usage, warnings, productName: p.product_name, totalGrams: p.total_grams,
    servings: p.servings,
  };
  if (p.intent === "other" || p.intent === "weight" || p.items.length === 0) {
    return { ...base, items: [], total: ZERO };
  }

  // a saved dish the parser named stays one item: drop ingredients it also listed for the same words
  const dishWords = p.items.filter((i) => savedDishOf(i, saved)).map((i) => i.original);
  p.items = p.items.filter((i) => savedDishOf(i, saved) || !dishWords.some((w) => coversWordsLoosely(w, i.original)));

  const items: (RecognizedItem | null)[] = p.items.map(() => null);
  const pending: Pending[] = [];

  for (const [index, item] of p.items.entries()) {
    // the shared cache would answer before the model could notice a saved product, so with any saved it is skipped
    if (!saved.length) {
      const cachedId = await deps.aliases?.get(aliasKey(item.name_en, item.state));
      const cached = cachedId ? await deps.foods.get(cachedId) : null;
      if (cached) {
        items[index] = make(item, cached, "cache", cached);
        continue;
      }
    }
    // a long recipe gets fewer candidates per ingredient so the pick request stays small and fast
    pending.push({ index, item, candidates: await candidates(deps.foods, item, p.items.length > 8 ? 6 : 12) });
  }

  if (pending.length) {
    const picked = await deps.llm.json<{ picks: Pick[] }>({
      step: "pick",
      system: PICK_SYSTEM,
      user: JSON.stringify({
        saved: saved.map((c) => {
          const n = c.per100 ?? c.fallback_per100;
          return { id: c.id, name: c.name, name_en: c.name_en, kind: c.kind, ...(n ? macros(n) : {}) };
        }),
        items: pending.map(({ index, item, candidates }) => ({
          index,
          original: item.original,
          label: item.label,
          name_en: item.name_en,
          state: item.state,
          dish: item.dish,
          // a CIQUAL name is a translation; the French original says what the food really is
          candidates: candidates.map((c) => ({ id: c.id, name: c.name, ...(c.name_fr ? { fr: c.name_fr } : {}), ...macros(c) })),
        })),
      }),
      schemaName: "pick",
      schema: PICK_SCHEMA,
      maxTokens: 200 + 140 * pending.length,
      ...(long || pending.length > 8 ? { timeoutMs: LONG_TIMEOUT_MS } : {}),
    });
    usage.push(picked.usage);

    for (const { index, item, candidates } of pending) {
      const pick = picked.data.picks?.find((x) => x.index === index);
      // the parser already said which saved dish it is; otherwise the pick step decides
      const chosen = savedDishOf(item, saved) ?? saved.find((c) => c.id === pick?.own_id) ?? saved.find((c) => c.id === pick?.food_id);
      const own = chosen && plausiblySame(item, chosen) ? chosen : undefined;
      if (chosen && !own) warnings.push(`saved "${chosen.name}" rejected for "${item.original}"`);
      const dbFood = candidates.find((c) => c.id === pick?.db_food_id) ?? candidates.find((c) => c.id === pick?.food_id);

      // a saved product wins whenever the model says the item is it
      if (own) {
        items[index] = await makePersonal(item, own, dbFood ?? null, deps.foods, warnings);
        continue;
      }
      const alternatives: Alternative[] = [];
      // the model sometimes puts its database choice only into db_food_id; it still is the choice
      const food = candidates.find((c) => c.id === pick?.food_id) ?? dbFood;
      if (food) {
        items[index] = withAlternatives(make(item, food, "db", food), alternatives);
        continue;
      }
      const est = pick && estimate(pick);
      if (est && isPlausible(est)) {
        items[index] = withAlternatives(make(item, null, "estimate", est), alternatives);
      } else {
        warnings.push(`no nutrition for "${item.original}"`);
        items[index] = withAlternatives(make(item, null, "none", ZERO), alternatives);
      }
    }
  }

  // the pick step may find the saved dish when the parser did not, and the parser may also have listed its ingredients
  // for the same words ("гречу с катлетой" → the dish + "Котлета"): those are part of the dish
  const dishes = (items as RecognizedItem[]).filter((i) => i.match === "personal" && saved.some((s) => s.product_id === i.product_id && s.kind === "recipe"));
  const done = (items as RecognizedItem[]).filter((i) => dishes.includes(i) || !dishes.some((d) => coversWordsLoosely(d.parsed.original, i.parsed.original)));
  return { ...base, items: done, total: rounded(sum(done.map((i) => i.total))) };
}

/**
 * The parser splits "курица с макаронами" into two foods unless it knows the user has a dish of that name, so it gets the
 * names of saved dishes and keeps a dish (however misspelled) as one item. Which dish it is stays the model's call.
 */
export function savedDishesNote(saved: PersonalFood[]): string {
  const dishes = saved.filter((s) => s.kind === "recipe").map((s) => s.name);
  if (!dishes.length) return "";
  return `\n\n## the user's saved dishes
${JSON.stringify(dishes)}
Before splitting the message into foods, compare it with this list. If the message (or a part of it) names one of these
dishes — even misspelled, in another word form, case or order, or shortened ("плов маминый" = "Мамин плов",
"мой шейк" = "Мой коктейль") — it is ONE item, never split into ingredients; this overrides "one item per distinct food":
saved_dish = that name exactly as written above, label = the same name, original = the user's words, name_en = a short
English name of the dish, count 1 and unit "serving" unless another count is given (for grams count and unit are null),
dish null. No other item for the same words.
Foods listed with their own separate amounts ("200г курицы и 100г макарон") are separate items as usual.`;
}

const macros = (n: Nutrients) => ({ kcal: n.kcal, protein: n.protein, fat: n.fat, carbs: n.carbs });

/**
 * The message answers the entry's edit button, so it is a fix of that entry: the parser alone cannot know it and took a
 * meal typed again with one more food for a new meal. Code still merges a "log" into the entry (mergeRetyped).
 */
export function fixingNote(lines: string[] | undefined): string {
  if (!lines?.length) return "";
  return `\n\n## the user is fixing an entry
The user pressed the button to fix this entry and the message is the fix:
${lines.map((l) => `- ${l}`).join("\n")}
- Answer "edit_last". Name targets with the user's words for a food of this entry.
- A food of the entry with a new amount → set_grams; "без молока", "убери X" → remove; "не X, а Y" → replace; a food
  that is not in the entry → add.
- The whole meal written out again (most of the foods of the entry are in it) → "log" with every food of the message,
  as for a new meal: code puts it into this entry.
- Label values for a food → the "values" edit, as usual.`;
}

/**
 * Safety net for the model's choice of a saved product. Code never picks one itself, it only vetoes a clear miss.
 * A FOOD must share a word with the item in English or the user's language (it caught "chicken breast" → saved "Яйцо").
 * A DISH is named freely ("мой шейк" is the saved "Мой коктейль"), so the parser — which knows the dish names — labels the
 * item with the dish name; an item it did not label so is an ingredient (milk in "кофе с молоком"), not the dish.
 */
/** The saved dish the parser named for this item, if it is one of the user's dishes. */
function savedDishOf(item: ParsedItem, saved: PersonalFood[]): PersonalFood | undefined {
  const name = item.saved_dish;
  return name ? saved.find((s) => s.kind === "recipe" && sameName(s.name, name)) : undefined;
}

function plausiblySame(item: ParsedItem, own: PersonalFood): boolean {
  // a shared word is not enough for a dish: plain "Курица" is not the saved "Курица с орзо", but every word of its name
  // in any form is ("Гречка с котлетой" for "Гречка с котлетами")
  if (own.kind === "recipe") {
    const words = `${item.label} ${item.original}`;
    return sameName(item.saved_dish ?? "", own.name) || sameName(item.label, own.name) || coversWords(words, own.name) ||
      coversWordsLoosely(words, own.name);
  }
  return sharesWord(item.name_en, own.name_en) || sharesWord(`${item.label} ${item.original}`, own.name);
}

const sameName = (a: string, b: string) => {
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return norm(a) === norm(b);
};

async function candidates(foods: FoodRepo, item: ParsedItem, max: number): Promise<Food[]> {
  // with no state the pick step prefers the cooked form for meat/grains, so make sure it is among the candidates
  const extra = item.state === "unknown" ? [`${item.name_en} cooked`] : [];
  const queries = [...new Set([...item.search, ...extra, item.name_en].map((q) => q.trim()).filter(Boolean))];
  const seen = new Map<string, Food>();
  for (const [i, q] of queries.entries()) {
    for (const f of await foods.search(q, i === 0 ? 6 : 3)) if (!seen.has(f.id)) seen.set(f.id, f);
  }
  return [...seen.values()].slice(0, max);
}

/**
 * The user's own product: its values (or, for weight-only products, the database match's), grams from its own
 * piece/pack weights when the amount was counted, and a dry→cooked conversion when the label is for the product
 * as sold but the user weighed it cooked.
 */
async function makePersonal(
  item: ParsedItem, own: PersonalFood, dbFood: Food | null, foods: FoodRepo, warnings: string[],
): Promise<RecognizedItem> {
  let per100 = own.per100 ?? (dbFood ? toNutrients(dbFood) : own.fallback_per100);
  // weight-only products (eggs of 60 g) take exact database values, so they are not approximate
  let estimated = own.estimated;
  if (!per100) {
    warnings.push(`no nutrition for own product "${own.name}"`);
    per100 = ZERO;
  }
  if (own.per100 && needsCookedConversion(own.state, item.state)) {
    const f = await cookedRatio(foods, item.name_en, own.state);
    if (f) per100 = applyFactor(per100, f);
    else warnings.push(`no cooked conversion for "${own.name}"`);
    estimated = true;
  }

  let grams = item.grams;
  let gramsEstimated = item.grams_estimated;
  let unitGramsKnown = true;
  const count = item.count ?? (own.kind === "recipe" && item.grams_estimated ? 1 : null);
  if (count !== null) {
    const fromUnits = gramsFor(count, item.unit, own.units);
    if (fromUnits !== null) {
      grams = fromUnits;
      gramsEstimated = false;
      const unit = findUnit(item.unit, own.units);
      unitGramsKnown = unit?.grams !== null;
    }
  }

  const parsed = { ...item, grams, grams_estimated: gramsEstimated };
  const food: Food = { id: own.id, source: "my", name: own.name, ...per100 };
  // the one way to switch: count it by the database instead
  const alternatives: Alternative[] = dbFood ? [{ ref: dbFood.id, label: dbFood.name, per100: toNutrients(dbFood) }] : [];
  return {
    ...make(parsed, food, "personal", per100),
    product_id: own.product_id,
    approx: estimated,
    unit_grams_known: unitGramsKnown,
    alternatives,
  };
}

const withAlternatives = (r: RecognizedItem, alternatives: Alternative[]): RecognizedItem =>
  alternatives.length ? { ...r, alternatives } : r;

const toNutrients = (f: Nutrients): Nutrients => ({ kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs, fiber: f.fiber });

const COOKED_WORDS = /\b(cooked|boiled|roasted|baked|fried|grilled|stewed)\b/i;

const PREP_WORDS = /\b(raw|dry|dried|uncooked|cooked|boiled|roasted|baked|fried|grilled|stewed|in|water|without|with|added|salt|unsalted|salted)\b/g;
const nameWords = (name: string) => new Set(name.toLowerCase().replace(PREP_WORDS, " ").match(/[a-z]+/g) ?? []);

/**
 * Generic dry/raw → cooked ratio for a food from the database, e.g. pasta ≈ 0.43, chicken breast ≈ 1.4.
 * The two entries must be the same food ("Pasta, dry, unenriched" → "Pasta, cooked, unenriched", not → "ravioli, cooked"),
 * so the pair with the most similar names wins (the more relevant raw entry and one table preferred).
 */
export async function cookedRatio(foods: FoodRepo, nameEn: string, labelState: LabelState): Promise<number | null> {
  const asSold = labelState === "raw" ? /\braw\b/i : /\b(dry|dried|raw|uncooked)\b/i;
  const befores = (await foods.search(`${nameEn} ${labelState === "raw" ? "raw" : "dry"}`, 8)).filter((f) => asSold.test(f.name));
  const afters = (await foods.search(`${nameEn} cooked`, 8)).filter((f) => COOKED_WORDS.test(f.name) && !asSold.test(f.name));
  let best: { score: number; factor: number } | null = null;
  for (const [bi, b] of befores.entries()) {
    const bw = nameWords(b.name);
    for (const [ai, a] of afters.entries()) {
      const factor = cookedFactor(b, a);
      if (factor === null) continue;
      const aw = nameWords(a.name);
      const common = [...aw].filter((w) => bw.has(w)).length;
      // share of words in common: "filled", "spinach" on one side only lower it; long names are not favoured
      const similarity = common / (aw.size + bw.size - common || 1);
      const score = similarity + (a.source === b.source ? 0.1 : 0) - bi * 0.02 - ai * 0.005;
      if (!best || score > best.score) best = { score, factor };
    }
  }
  return best?.factor ?? null;
}

function make(parsed: ParsedItem, food: Food | null, match: RecognizedItem["match"], per100: Nutrients): RecognizedItem {
  const n = toNutrients(per100);
  return { parsed, food, match, per100: n, total: rounded(scale(n, parsed.grams)) };
}

function estimate(p: Pick): Nutrients | null {
  if (p.est_kcal == null) return null;
  return {
    kcal: p.est_kcal, protein: p.est_protein ?? 0, fat: p.est_fat ?? 0, carbs: p.est_carbs ?? 0, fiber: p.est_fiber ?? 0,
  };
}

/**
 * Models sometimes put a stress mark into a word they do not know ("Бульда́г"); a label with it would be saved as another
 * product than the same word typed plainly. Only the combining acute goes: й and ё keep their marks.
 */
export const noStress = (s: string) => s.normalize("NFD").replace(/\u0301/g, "").normalize("NFC");

/** The schema is enforced by the provider, but never trust it blindly. */
function sanitize(r: ParseResult, warnings: string[]): ParseResult {
  const intent = INTENTS.includes(r?.intent) ? r.intent : "other";
  const items = (Array.isArray(r?.items) ? r.items : [])
    .filter((i) => i && typeof i.name_en === "string" && i.name_en.trim())
    .map((i): ParsedItem => {
      let grams = Number(i.grams);
      let gramsEstimated = Boolean(i.grams_estimated);
      if (!Number.isFinite(grams) || grams <= 0 || grams > MAX_GRAMS) {
        warnings.push(`bad grams for "${i.original}": ${i.grams}`);
        // no weight at all ("а в шаурме сколько?" came back as 0 g) is a typical 100 g, not 1 g
        grams = Number.isFinite(grams) && grams > MAX_GRAMS ? MAX_GRAMS : 100;
        gramsEstimated = true;
      }
      const count = Number(i.count);
      return {
        original: String(i.original ?? i.name_en),
        label: noStress(typeof i.label === "string" && i.label.trim() ? i.label.trim() : String(i.original ?? i.name_en)),
        name_en: i.name_en.trim(),
        search: Array.isArray(i.search) ? i.search.filter((s) => typeof s === "string").slice(0, 3) : [],
        state: FOOD_STATES.includes(i.state) ? i.state : "unknown",
        grams,
        grams_estimated: gramsEstimated,
        count: i.count != null && Number.isFinite(count) && count > 0 && count <= 50 ? count : null,
        unit: UNIT_KEYS.includes(i.unit as never) ? i.unit : null,
        dish: typeof i.dish === "string" && i.dish ? i.dish : null,
        saved_dish: typeof i.saved_dish === "string" && i.saved_dish.trim() ? i.saved_dish.trim() : null,
        // values need a number; a bare "на упаковке" is not something the label reader can use
        label_text: typeof i.label_text === "string" && /\d/.test(i.label_text) ? i.label_text.trim() : null,
      };
    });
  const w = Number(r?.weight_kg);
  const saving = intent === "save_product" || intent === "save_recipe" || intent === "recipe";
  const recipe = intent === "save_recipe" || intent === "recipe";
  const total = Number(r?.total_grams);
  const servings = Number(r?.servings);
  return {
    intent,
    items,
    weight_kg: intent === "weight" && Number.isFinite(w) && w > 20 && w < 400 ? w : null,
    edits: intent === "edit_last" && Array.isArray(r?.edits) ? r.edits : [],
    product_name: saving && typeof r?.product_name === "string" && r.product_name.trim() ? r.product_name.trim() : null,
    total_grams: recipe && Number.isFinite(total) && total > 0 && total <= 20000 ? total : null,
    servings: intent === "recipe" && r?.servings != null && Number.isInteger(servings) && servings > 0 && servings <= 100 ? servings : null,
  };
}
