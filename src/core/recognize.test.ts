// The safety net over the model's choice of a saved product (scripted model, real food DB, no network).
import { describe, expect, test } from "bun:test";
import { sqliteFoodRepo } from "../local/sqlite-repo";
import type { LlmClient } from "./llm";
import { fixingNote, noStress, recognize, savedDishesNote } from "./recognize";
import type { ParsedItem, PersonalFood } from "./types";

const n = (kcal: number, protein: number, fat: number, carbs: number) => ({ kcal, protein, fat, carbs, fiber: 0 });
const EGG: PersonalFood = {
  id: "my:3", product_id: 3, name: "Яйцо", name_en: "egg", kind: "food", per100: null, fallback_per100: n(143, 12.6, 9.5, 0.7),
  units: [{ key: "piece", grams: 60 }], state: "as_is", estimated: false,
};
const SHAKE: PersonalFood = {
  id: "my:1", product_id: 1, name: "Мой коктейль", name_en: "my protein shake", kind: "recipe", per100: n(85, 9, 2, 8),
  fallback_per100: null, units: [{ key: "serving", grams: 450 }], state: "as_is", estimated: false,
};

const item = (p: Partial<ParsedItem> & Pick<ParsedItem, "label" | "name_en">): ParsedItem => ({
  original: p.label, search: [p.name_en], state: "unknown", grams: 200, grams_estimated: false, count: null, unit: null, dish: null, ...p,
});

const PASTA_DISH: PersonalFood = {
  id: "my:5", product_id: 5, name: "КУРОЧКА МАКАРОНИИ", name_en: "КУРОЧКА МАКАРОНИИ", kind: "recipe", per100: n(147, 12, 2, 20),
  fallback_per100: null, units: [{ key: "serving", grams: 280 }], state: "as_is", estimated: false,
};

/**
 * A model that parses into `parsed` (or into `parse(system)` when given) and then always claims the first item is saved
 * product `ownId`.
 */
function model(parsed: ParsedItem, ownId: string, parse?: (system: string) => ParsedItem[]): LlmClient {
  return {
    model: "scripted",
    async json<T>(req: { step: string; user: string; system: string }) {
      const usage = { step: req.step as "parse", promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
      if (req.step === "parse") {
        const items = parse ? parse(req.system) : [parsed];
        return { data: { intent: "log", items, weight_kg: null, edits: [], product_name: null, total_grams: null } as T, usage };
      }
      const { items } = JSON.parse(req.user) as { items: { index: number; candidates: { id: string }[] }[] };
      const db = items[0].candidates[0]?.id ?? null;
      const picks = [{ index: 0, food_id: ownId, own_id: ownId, db_food_id: db, est_kcal: null, est_protein: null, est_fat: null, est_carbs: null, est_fiber: null }];
      return { data: { picks } as T, usage };
    },
  };
}

describe("saved product veto", () => {
  const foods = sqliteFoodRepo();

  test("a saved food that is clearly another food is rejected: chicken is not the saved egg", async () => {
    const chicken = item({ label: "Куриная грудка", name_en: "chicken breast", search: ["chicken breast raw"] });
    const r = await recognize("200г куриной грудки", { llm: model(chicken, "my:3"), foods, personal: { all: async () => [EGG, SHAKE] } });
    expect(r.items[0].match).toBe("db");
    expect(r.items[0].food?.name.toLowerCase()).toContain("chicken");
    expect(r.items[0].product_id ?? null).toBeNull();
  });

  test("the same food under another word is kept: «яйца» is the saved egg", async () => {
    const eggs = item({ label: "Яйцо", name_en: "egg", search: ["egg whole raw"], count: 2, unit: "piece", grams: 100, grams_estimated: true });
    const r = await recognize("2 яйца", { llm: model(eggs, "my:3"), foods, personal: { all: async () => [EGG] } });
    expect(r.items[0].match).toBe("personal");
    expect(r.items[0].parsed.grams).toBe(120); // 2 × my 60 g
  });

  test("dishes are named freely: «мой шейк», labelled by the parser as the saved «Мой коктейль», is it", async () => {
    const shake = item({ label: "Мой коктейль", original: "мой шейк", name_en: "shake", search: ["protein shake"], count: 1, unit: "serving", grams_estimated: true });
    const r = await recognize("мой шейк", { llm: model(shake, "my:1"), foods, personal: { all: async () => [SHAKE] } });
    expect(r.items[0].match).toBe("personal");
    expect(r.items[0].parsed.grams).toBe(450);
  });

  test("a food is not a saved dish that has it in the name: «Курица» is not «Курица с орзо»", async () => {
    const dish: PersonalFood = { ...SHAKE, id: "my:7", product_id: 7, name: "Курица с орзо", name_en: "Курица с орзо" };
    const chicken = item({ label: "Курица", original: "курица 100г", name_en: "chicken breast", search: ["chicken breast roasted"] });
    const r = await recognize("курица 100г", { llm: model(chicken, "my:7"), foods, personal: { all: async () => [dish] } });
    expect(r.items[0].match).toBe("db");
  });

  test("a dish named in another form is kept: «Гречка с котлетой» is the saved «Гречка с котлетами»", async () => {
    const dish: PersonalFood = { ...SHAKE, id: "my:8", product_id: 8, name: "Гречка с котлетами", name_en: "Гречка с котлетами" };
    const it = item({ label: "Гречка с котлетой", original: "гречу с катлетой", name_en: "buckwheat with cutlet", count: 1, unit: "serving" });
    const r = await recognize("гречу с катлетой", { llm: model(it, "my:8"), foods, personal: { all: async () => [dish] } });
    expect(r.items[0].match).toBe("personal");
  });

  test("the parser names the saved dish: it is used under any label, and ingredients listed again for the same words are dropped", async () => {
    // what the free model really returned once for «куричку мокорони»
    const dish = item({ label: "Курица с макаронами", original: "куричку мокорони", name_en: "chicken with pasta", saved_dish: "КУРОЧКА МАКАРОНИИ", grams_estimated: true });
    const pasta = item({ label: "Макароны", original: "мокорони", name_en: "pasta" });
    const r = await recognize("куричку мокорони", { llm: model(dish, "none", () => [dish, pasta]), foods, personal: { all: async () => [PASTA_DISH] } });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].match).toBe("personal");
    expect(r.items[0].parsed.grams).toBe(280);
  });

  test("typos in a dish name pass the safety net, other foods do not", async () => {
    const { coversWordsLoosely } = await import("./text");
    expect(coversWordsLoosely("Курица с макаронами куричку мокорони", "КУРОЧКА МАКАРОНИИ")).toBe(true);
    expect(coversWordsLoosely("Гречка с котлетой", "Гречка с котлетами")).toBe(true);
    expect(coversWordsLoosely("Курица курица 100г", "Курица с орзо")).toBe(false);
    expect(coversWordsLoosely("Молоко молоком", "Мой коктейль")).toBe(false);
    expect(coversWordsLoosely("Макароны", "КУРОЧКА МАКАРОНИИ")).toBe(false);
  });

  test("an ingredient is not a saved dish: milk in «кофе с молоком» is not «Мой коктейль»", async () => {
    const milk = item({ label: "Молоко", original: "молоком", name_en: "milk", search: ["milk"] });
    const r = await recognize("кофе с молоком", { llm: model(milk, "my:1"), foods, personal: { all: async () => [SHAKE] } });
    expect(r.items[0].match).toBe("db");
    expect(r.items[0].product_id ?? null).toBeNull();
  });

  test("the parser is told the saved dish names, so a misspelled dish stays one item and counts as one serving", async () => {
    expect(savedDishesNote([EGG])).toBe(""); // only dishes, foods are never split anyway
    const note = savedDishesNote([EGG, PASTA_DISH]);
    expect(note).toContain('["КУРОЧКА МАКАРОНИИ"]');
    // a parser that keeps the dish whole only when it knows about it, like the real one
    const dish = item({ label: "КУРОЧКА МАКАРОНИИ", original: "куричку мокорони", name_en: "chicken pasta", count: 1, unit: "serving", grams_estimated: true });
    const split = [item({ label: "Курица", name_en: "chicken" }), item({ label: "Макароны", name_en: "pasta" })];
    const parse = (system: string) => (system.includes("КУРОЧКА МАКАРОНИИ") ? [dish] : split);
    const r = await recognize("куричку мокорони", { llm: model(dish, "my:5", parse), foods, personal: { all: async () => [EGG, PASTA_DISH] } });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].match).toBe("personal");
    expect(r.items[0].parsed.grams).toBe(280);
  });

  test("a long message (a pasted recipe) gets more output tokens and a longer wait than a short one", async () => {
    const reqs: { step: string; maxTokens: number; timeoutMs?: number }[] = [];
    const flour = item({ label: "Мука", name_en: "wheat flour", search: ["wheat flour white"], grams: 600 });
    const llm: LlmClient = {
      model: "scripted",
      async json<T>(req: { step: string; maxTokens: number; timeoutMs?: number; user: string }) {
        reqs.push({ step: req.step, maxTokens: req.maxTokens, timeoutMs: req.timeoutMs });
        const usage = { step: req.step as "parse", promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
        if (req.step === "parse") {
          return { data: { intent: "recipe", items: [flour], weight_kg: null, edits: [], product_name: "Хлеб", total_grams: null, servings: 8 } as T, usage };
        }
        const { items } = JSON.parse(req.user) as { items: { index: number; candidates: { id: string }[] }[] };
        return { data: { picks: items.map((i) => ({ index: i.index, food_id: i.candidates[0].id, own_id: null, db_food_id: null })) } as T, usage };
      },
    };
    const r = await recognize(`Хлеб\n${"Мука 600 г, вода 400 г, дрожжи, соль. ".repeat(10)}`, { llm, foods });
    expect(r.intent).toBe("recipe");
    expect(r.servings).toBe(8);
    expect(reqs[0].maxTokens).toBeGreaterThan(1500);
    expect(reqs.every((x) => x.timeoutMs === 90_000)).toBe(true);
    reqs.length = 0;
    await recognize("мука 600г", { llm, foods });
    expect(reqs.every((x) => x.timeoutMs === undefined)).toBe(true);
  });

  test("the pick step sees French originals of CIQUAL entries, and CoFID before CIQUAL before USDA", async () => {
    let pickInput = "";
    const quark = item({ label: "Творожный сыр", name_en: "cream cheese", search: ["cream cheese"], grams: 120 });
    const llm: LlmClient = {
      model: "scripted",
      async json<T>(req: { step: string; user: string }) {
        const usage = { step: req.step as "parse", promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
        if (req.step === "parse") return { data: { intent: "log", items: [quark], weight_kg: null, edits: [], product_name: null, total_grams: null, servings: null } as T, usage };
        pickInput = req.user;
        return { data: { picks: [] } as T, usage };
      },
    };
    await recognize("120г творожного сыра", { llm, foods });
    const cands = (JSON.parse(pickInput) as { items: { candidates: { id: string; name: string; fr?: string }[] }[] }).items[0].candidates;
    const ciqual = cands.filter((c) => c.id.startsWith("ciqual:"));
    expect(ciqual.length).toBeGreaterThan(0);
    expect(ciqual.every((c) => typeof c.fr === "string" && c.fr.length > 0)).toBe(true);
    expect(cands.filter((c) => !c.id.startsWith("ciqual:")).every((c) => c.fr === undefined)).toBe(true);
    // the translation trap is renamed in the database: quark is not offered as cream cheese
    expect(cands.some((c) => /fresh cream cheese/i.test(c.name))).toBe(false);
    expect(cands.some((c) => c.id.startsWith("cofid:") && /cream cheese type/.test(c.name))).toBe(true);
  });

  test("among equally good matches CoFID comes first, then CIQUAL, then USDA", async () => {
    const { rerank } = await import("./food-repo");
    const n = { kcal: 1, protein: 0, fat: 0, carbs: 0, fiber: 0 };
    const hits = [
      { id: "usda:1", source: "usda", name: "Butter, salted", ...n },
      { id: "ciqual:1", source: "ciqual", name: "Butter, salted", ...n },
      { id: "cofid:1", source: "cofid", name: "Butter, salted", ...n },
    ];
    expect(rerank(["butter"], hits).map((h) => h.source)).toEqual(["cofid", "ciqual", "usda"]);
  });
});

describe("label values in a food message", () => {
  const foods = sqliteFoodRepo();
  /** Parses into one yogurt with `label_text`, then picks the first database candidate. */
  const llm = (label_text: string): LlmClient => ({
    model: "scripted",
    async json<T>(req: { step: string; user: string }) {
      const usage = { step: req.step as "parse", promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
      if (req.step === "parse") {
        const items = [item({ label: "Йогурт", name_en: "yogurt", grams: 150, label_text })];
        return { data: { intent: "log", items, weight_kg: null, edits: [], product_name: null, total_grams: null } as T, usage };
      }
      const { items } = JSON.parse(req.user) as { items: { candidates: { id: string }[] }[] };
      const db = items[0].candidates[0]?.id ?? null;
      const picks = [{ index: 0, food_id: db, own_id: null, db_food_id: db, est_kcal: null, est_protein: null, est_fat: null, est_carbs: null, est_fiber: null }];
      return { data: { picks } as T, usage };
    },
  });

  test("kept word for word when they have a number, dropped when they do not", async () => {
    const withValues = await recognize("йогурт 150г", { llm: llm(" 95 ккал Б 4 на 100 г "), foods });
    expect(withValues.items[0].parsed.label_text).toBe("95 ккал Б 4 на 100 г");
    const without = await recognize("йогурт 150г", { llm: llm("с упаковки"), foods });
    expect(without.items[0].parsed.label_text).toBeNull();
  });
});

test("a stress mark the model put into a label is dropped, й and ё stay", () => {
  expect(noStress("Бульда\u0301г")).toBe("Бульдаг");
  expect(noStress("Йогурт с мёдом")).toBe("Йогурт с мёдом");
});

test("the parser hears about the entry being fixed only when there is one", () => {
  expect(fixingNote(undefined)).toBe("");
  expect(fixingNote([])).toBe("");
  const note = fixingNote(["Креветки, сырые · 100 g", "Сыр · 40 g"]);
  expect(note).toContain("- Креветки, сырые · 100 g\n- Сыр · 40 g");
  expect(note).toContain('"edit_last"');
});
