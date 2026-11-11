// Whole-bot scenario test: fake Telegram API (recorded, never sent) and a scripted model. Costs nothing.
import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LlmClient } from "../core/llm";
import type { ParsedItem, ParseResult } from "../core/types";
import { bunSql } from "../local/bun-sql";
import { createBot } from "./app";
import { migrate } from "./sql";
import { createStore, type Meal, type MealItem, personalSource } from "./store";
import { mealButton } from "./format";
import { buttonName } from "./stats";
import { sharesWord } from "../core/text";

const ADMIN = 1;
const FRIEND = 2;
const STRANGER = 3;

const item = (p: Partial<ParsedItem> & Pick<ParsedItem, "name_en" | "label" | "grams">): ParsedItem => ({
  original: p.label, search: [p.name_en], state: "unknown", grams_estimated: false, count: null, unit: null, dish: null, ...p,
});
const parse = (p: Partial<ParseResult>): ParseResult => ({ intent: "log", items: [], weight_kg: null, edits: [], product_name: null, total_grams: null, servings: null, ...p });

const SCRIPT: Record<string, ParseResult> = {
  "Пуддинг 200 г": parse({ items: [item({ label: "Пуддинг", name_en: "pudding", grams: 200 })] }),
  "бутер ветчина сыр хлеб": parse({
    items: [
      item({ label: "Ветчина", name_en: "ham", grams: 40, grams_estimated: true, dish: "Бутерброд" }),
      item({ label: "Сыр", name_en: "cheddar cheese", grams: 20, grams_estimated: true, dish: "Бутерброд" }),
      item({ label: "Хлеб", name_en: "white bread", search: ["bread white"], grams: 60, grams_estimated: true, dish: "Бутерброд" }),
    ],
  }),
  "200г сырой курицы + орзо 50г": parse({
    items: [
      item({ label: "Куриная грудка, сырая", name_en: "chicken breast", search: ["chicken breast raw"], state: "raw", grams: 200 }),
      item({ label: "Орзо, сухое", name_en: "orzo pasta", search: ["pasta dry"], state: "dry", grams: 50 }),
    ],
  }),
  // the whole meal typed again after «Изменить вес или продукты»: the parser sees a new meal
  "200г сырой курицы, орзо 60г, сыр 40 г": parse({
    items: [
      item({ label: "Куриная грудка, сырая", name_en: "chicken breast", search: ["chicken breast raw"], state: "raw", grams: 200 }),
      item({ label: "Орзо, сухое", name_en: "orzo pasta", search: ["pasta dry"], state: "dry", grams: 60 }),
      item({ label: "Сыр", name_en: "cheddar cheese", search: ["cheddar cheese"], grams: 40 }),
    ],
  }),
  "курица была 250": parse({ intent: "edit_last", edits: [{ action: "set_grams", target: "курица", grams: 250, item_index: null }] }),
  "сколько в банане?": parse({ intent: "info", items: [item({ label: "Банан", name_en: "banana", search: ["bananas raw"], grams: 120, grams_estimated: true })] }),
  "вес 79,5": parse({ intent: "weight", weight_kg: 79.5 }),
  "напиши стих": parse({ intent: "other" }),
  "бжу 10/22/2": parse({ intent: "other" }),
  // label values typed with the food, and as an edit of the last entry
  "творожный сыр 120г, 116 ккал Б 6 Ж 7 У 5 на 100г": parse({
    items: [item({ label: "Творожный сыр", name_en: "cream cheese", search: ["cream cheese"], grams: 120, label_text: "116 ккал Б 6 Ж 7 У 5 на 100г" })],
  }),
  "творожный сыр 100г, на упаковке 1 состав": parse({
    items: [item({ label: "Творожный сыр", name_en: "cream cheese", search: ["cream cheese"], grams: 100, label_text: "на упаковке 1 состав" })],
  }),
  "а у творожного сыра белки 10 жиры 22 углеводы 2": parse({
    intent: "edit_last", edits: [{ action: "values", target: "творожного сыра", grams: null, item_index: null }],
  }),
  "добавь банан 120г, а у сыра Б 10 Ж 22 У 2": parse({
    intent: "edit_last",
    edits: [{ action: "add", target: null, grams: null, item_index: 0 }, { action: "values", target: "сыра", grams: null, item_index: null }],
    items: [item({ label: "Банан", name_en: "banana", search: ["bananas raw"], grams: 120 })],
  }),
};

// ---- own products: what the parser returns for each message ----
Object.assign(SCRIPT, {
  "творог 200г": parse({ items: [item({ label: "Творог", name_en: "cottage cheese", search: ["cottage cheese"], grams: 200 })] }),
  "полпачки творога": parse({
    items: [item({ label: "Творог", name_en: "cottage cheese", search: ["cottage cheese"], grams: 90, grams_estimated: true, count: 0.5, unit: "pack" })],
  }),
  "печенье 3 шт": parse({
    items: [item({ label: "Печенье", name_en: "biscuit", search: ["biscuits"], grams: 36, grams_estimated: true, count: 3, unit: "piece" })],
  }),
  "одно печенье 12 грамм": parse({
    items: [item({ original: "одно печенье 12 грамм", label: "Печенье", name_en: "biscuit", search: ["biscuits"], grams: 12, count: 1, unit: "piece" })],
  }),
  "две ложки кукурузы, 300мл молока": parse({
    items: [
      item({ original: "две ложки кукурузы", label: "Кукуруза", name_en: "sweetcorn", search: ["sweetcorn"], grams: 30, grams_estimated: true, count: 2, unit: "piece" }),
      item({ original: "300мл молока", label: "Молоко", name_en: "milk", search: ["milk semi-skimmed"], grams: 300 }),
    ],
  }),
  "хлеб тостовый 4 ломтика": parse({
    items: [item({ label: "Хлеб тостовый", name_en: "white bread toasted", search: ["bread white"], grams: 120, grams_estimated: true, count: 4, unit: "slice" })],
  }),
  "2 яйца": parse({ items: [item({ label: "Яйцо", name_en: "egg", search: ["egg whole raw"], grams: 100, grams_estimated: true, count: 2, unit: "piece" })] }),
  "запомни: творог Простоквашино 5% — 121 ккал Б 18 Ж 5 на 100г, пачка 180г": parse({ intent: "save_product", product_name: "Творог Простоквашино 5%" }),
  "запомни: творог Простоквашино 5% — 130 ккал Б 20 Ж 5 на 100г": parse({ intent: "save_product", product_name: "Творог Простоквашино 5%" }),
  "мои яйца по 60г": parse({ intent: "save_product", product_name: "Яйцо" }),
  "запомни: макароны Barilla 350 ккал Б 12 Ж 1,5 У 70 на 100г": parse({ intent: "save_product", product_name: "Макароны Barilla" }),
  "200г варёных макарон Barilla": parse({
    items: [item({ label: "Макароны Barilla, варёные", name_en: "pasta", search: ["pasta cooked"], state: "boiled", grams: 200 })],
  }),
  "запомни: протеиновый батончик 210 ккал Б 20 Ж 8 У 15 за штуку": parse({ intent: "save_product", product_name: "Протеиновый батончик" }),
  "протеиновый батончик": parse({
    items: [item({ label: "Протеиновый батончик", name_en: "protein bar", search: ["protein bar"], grams: 60, grams_estimated: true, count: 1, unit: "piece" })],
  }),
  "запомни блюдо мой коктейль: 30г протеина, 300мл молока": parse({
    intent: "save_recipe",
    product_name: "Мой коктейль",
    items: [
      item({ label: "Протеин", name_en: "whey protein powder", search: ["whey protein powder"], grams: 30 }),
      item({ label: "Молоко", name_en: "milk", search: ["milk whole"], grams: 300 }),
    ],
  }),
  "мой коктейль": parse({
    items: [item({ label: "Мой коктейль", name_en: "protein shake", search: ["protein shake"], grams: 400, grams_estimated: true, count: 1, unit: "serving" })],
  }),
  "запомни блюдо: овсянка 50г и банан 120г": parse({
    intent: "save_recipe",
    items: [
      item({ label: "Овсянка", name_en: "oats", search: ["oats"], grams: 50 }),
      item({ label: "Банан", name_en: "banana", search: ["bananas raw"], grams: 120 }),
    ],
  }),
});

// ---- pasted recipes and spices ----
const CINNABON = "Синнабоны на 12 штук\nМука 600 г\nМолоко 235 г\nСахар 110 г\nМасло 90 г\nСоль 4 г\nВыпекать 30 минут при 180";
const SYRNIKI = "Творог 500 г\nМука 40 г\nСоль\nОбжарить с двух сторон";
Object.assign(SCRIPT, {
  [CINNABON]: parse({
    intent: "recipe", product_name: "Синнабоны", servings: 12,
    items: [
      item({ label: "Мука пшеничная", name_en: "wheat flour", search: ["wheat flour white all-purpose"], grams: 600 }),
      item({ label: "Молоко", name_en: "milk", search: ["milk whole"], grams: 235 }),
      item({ label: "Сахар", name_en: "sugar", search: ["sugars granulated"], grams: 110 }),
      item({ label: "Масло сливочное", name_en: "butter", search: ["butter salted"], grams: 90 }),
      item({ label: "Специи", name_en: "spices", search: ["spices"], grams: 4 }),
    ],
  }),
  [SYRNIKI]: parse({
    intent: "recipe",
    items: [
      item({ label: "Творог", name_en: "cottage cheese", search: ["cottage cheese"], grams: 500 }),
      item({ label: "Мука пшеничная", name_en: "wheat flour", search: ["wheat flour white all-purpose"], grams: 40 }),
    ],
  }),
  "курица 100г, соль перец паприка, лук, чеснок, картошка": parse({
    items: [
      item({ label: "Курица", name_en: "chicken breast", search: ["chicken breast roasted"], grams: 100 }),
      item({ label: "Картофель", name_en: "potato", search: ["potatoes boiled"], grams: 150, grams_estimated: true }),
      item({ label: "Лук", name_en: "onion", search: ["onions raw"], grams: 30, grams_estimated: true }),
      item({ label: "Чеснок", name_en: "garlic", search: ["garlic raw"], grams: 3, grams_estimated: true }),
      item({ label: "Специи", name_en: "spices", search: ["spices"], grams: 2, grams_estimated: true }),
    ],
  }),
});

const NO_INFO = { name: null, name_en: null, basis: null, kcal: null, protein: null, fat: null, carbs: null, unit_key: null, unit_grams: null, state: null };
// what the label reader returns; edits from a card arrive as "for: <product>\n<text>"
const PRODUCT_SCRIPT: Record<string, Record<string, unknown>> = {
  "for: Творог\nв 100 г: 120 ккал Б 20 Ж 5 У 3": { basis: "per100", kcal: 120, protein: 20, fat: 5, carbs: 3 },
  "for: Творог\nв 100 г: 120 ккал Б 20 Ж 5 У 30": { basis: "per100", kcal: 120, protein: 20, fat: 5, carbs: 30 },
  "for: Творог\nне знаю": {},
  "for: Творожный сыр\n116 ккал Б 6 Ж 7 У 5 на 100г": { basis: "per100", kcal: 116, protein: 6, fat: 7, carbs: 5 },
  "for: Творожный сыр\nна упаковке 1 состав": {},
  // the model once invented "60 g" here; the reader must drop it because 60 is not in the text
  "for: Яйцо\ncounted in: piece\nяйцко 6 белкоу": { name: "Яйцо", name_en: "egg", unit_key: "piece", unit_grams: 60 },
  "for: Яйцо\ncounted in: piece\nяйцо 6 белка": { name: "Яйцо", name_en: "egg", basis: "per_unit", protein: 6, unit_key: "piece", typical_unit_grams: 50 },
  "запомни: творог Простоквашино 5% — 121 ккал Б 18 Ж 5 на 100г, пачка 180г": {
    name: "Творог Простоквашино 5%", name_en: "cottage cheese 5%", basis: "per100", kcal: 121, protein: 18, fat: 5, unit_key: "pack", unit_grams: 180,
  },
  "запомни: творог Простоквашино 5% — 130 ккал Б 20 Ж 5 на 100г": {
    name: "Творог Простоквашино 5%", name_en: "cottage cheese 5%", basis: "per100", kcal: 130, protein: 20, fat: 5,
  },
  // the reader is told the entry is counted in slices; if it still says «piece», the bot keeps the slice anyway
  "for: Хлеб тостовый\ncounted in: slice\nВ 100 граммах: б 7.8 ж 1.4 у 49\n1 шт=23 г": { basis: "per100", protein: 7.8, fat: 1.4, carbs: 49, unit_key: "piece", unit_grams: 23 },
  "for: Печенье\ncounted in: piece\nв 100 г: 450 ккал Б 6 Ж 20 У 60": { basis: "per100", kcal: 450, protein: 6, fat: 20, carbs: 60 },
  "мои яйца по 60г": { name: "Яйцо", name_en: "egg", unit_key: "piece", unit_grams: 60 },
  "запомни: макароны Barilla 350 ккал Б 12 Ж 1,5 У 70 на 100г": {
    name: "Макароны Barilla", name_en: "pasta", basis: "per100", kcal: 350, protein: 12, fat: 1.5, carbs: 70,
  },
  "запомни: протеиновый батончик 210 ккал Б 20 Ж 8 У 15 за штуку": {
    name: "Протеиновый батончик", name_en: "protein bar", basis: "per_unit", kcal: 210, protein: 20, fat: 8, carbs: 15, unit_key: "piece",
  },
};

let llmCalls = 0;
let lastParseSystem = "";
let llmFailure: { step: string; error: Error } | null = null;
const llm: LlmClient = {
  model: "scripted",
  async json<T>(req: { step: string; user: string; system?: string }) {
    llmCalls++;
    if (llmFailure?.step === req.step) throw llmFailure.error;
    if (req.step === "parse") lastParseSystem = req.system ?? "";
    const usage = { step: req.step as "parse", promptTokens: 0, completionTokens: 0, cost: 0.0003, latencyMs: 1 };
    if (req.step === "parse" && (req as { schemaName?: string }).schemaName === "product") {
      const r = PRODUCT_SCRIPT[req.user];
      if (!r) throw new Error(`no product script for ${JSON.stringify(req.user)}`);
      return { data: { ...NO_INFO, ...r } as T, usage };
    }
    if (req.step === "parse") {
      const r = SCRIPT[req.user];
      if (!r) throw new Error(`no script for ${req.user}`);
      return { data: r as T, usage };
    }
    // pick: the real model gets all saved products and decides; here a shared word stands in for its judgement
    const { saved = [], items } = JSON.parse(req.user) as {
      saved?: { id: string; name: string }[];
      items: { index: number; original: string; name_en: string; candidates: { id: string }[] }[];
    };
    const picks = items.map((i) => {
      const db = i.candidates[0]?.id ?? null;
      const own = saved.find((p) => sharesWord(`${i.original} ${i.name_en}`, p.name))?.id ?? null;
      return { index: i.index, food_id: own ?? db, own_id: own, db_food_id: db, est_kcal: null, est_protein: null, est_fat: null, est_carbs: null, est_fiber: null };
    });
    return { data: { picks } as T, usage };
  },
};

interface Sent {
  method: string; chat_id?: number; text?: string; caption?: string; media?: { caption?: string };
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] };
}
const sent: Sent[] = [];
let updateId = 0;
let messageId = 100;
let bot: ReturnType<typeof createBot>;
// the /week picture: the SVG is kept for checks, the PNG is a stand-in (real rendering is tested in src/local/png.test.ts)
const svgs: string[] = [];
let renderFails = false;
async function renderPng(svg: string) {
  if (renderFails) throw new Error("renderer is down");
  svgs.push(svg);
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
}
let db: Database;

const user = (id: number) => ({ id, is_bot: false, first_name: `User${id}`, username: `u${id}`, language_code: "ru" });
const chat = (id: number) => ({ id, type: "private" as const, first_name: `User${id}` });

async function say(from: number, text: string) {
  sent.length = 0;
  const cmd = text.match(/^\/\w+/);
  await bot.handleUpdate({
    update_id: ++updateId,
    message: {
      message_id: ++messageId, date: Math.floor(Date.now() / 1000), chat: chat(from), from: user(from), text,
      ...(cmd ? { entities: [{ type: "bot_command", offset: 0, length: cmd[0].length }] } : {}),
    },
  } as never);
  return sent.filter((s) => s.method === "sendMessage" || s.method === "editMessageText");
}

async function tap(from: number, data: string) {
  sent.length = 0;
  await bot.handleUpdate({
    update_id: ++updateId,
    callback_query: {
      id: String(updateId), from: user(from), chat_instance: "x", data,
      message: { message_id: ++messageId, date: Math.floor(Date.now() / 1000), chat: chat(from), text: "…" },
    },
  } as never);
  return sent.filter((s) => s.method === "sendMessage" || s.method === "editMessageText" || s.method === "editMessageReplyMarkup");
}

const buttons = (s: Sent | undefined) => s?.reply_markup?.inline_keyboard.flat().map((b) => b.callback_data) ?? [];
const last = (xs: Sent[]) => xs[xs.length - 1];
const labeled = (s: Sent, label: string) => s.reply_markup!.inline_keyboard.flat().find((b) => b.text === label)!.callback_data;

beforeAll(async () => {
  const path = join(mkdtempSync(join(tmpdir(), "kbju-")), "bot.sqlite");
  copyFileSync(join(import.meta.dir, "..", "..", "data", "foods.sqlite"), path);
  db = new Database(path);
  const sql = bunSql(db);
  await migrate(sql);
  bot = createBot({
    token: "test", sql, llm, adminId: ADMIN, limits: { perDay: 1000, perMinute: 1000 }, renderPng,
    botInfo: { id: 42, is_bot: true, first_name: "Test", username: "test_bot", can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never,
  });
  bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, ...(payload as object) } as Sent);
    const result = method === "sendMessage" || method === "editMessageText"
      ? { message_id: ++messageId, date: 0, chat: chat((payload as { chat_id: number }).chat_id ?? 0), text: (payload as { text: string }).text }
      : true;
    return { ok: true, result } as never;
  });
});

describe("access", () => {
  test("a new user waits for approval, the admin gets a request", async () => {
    const out = await say(FRIEND, "/start");
    expect(out.find((s) => s.chat_id === FRIEND)?.text).toContain("Заявка отправлена");
    const req = out.find((s) => s.chat_id === ADMIN);
    expect(req?.text).toContain("Новая заявка");
    expect(buttons(req)).toEqual([`acc:ok:${FRIEND}`, `acc:no:${FRIEND}`]);
  });

  test("pending users never reach the model", async () => {
    const before = llmCalls;
    const out = await say(FRIEND, "200г сырой курицы + орзо 50г");
    expect(last(out).text).toContain("Заявка отправлена");
    expect(llmCalls).toBe(before);
  });

  test("a repeated /start does not spam the admin", async () => {
    const out = await say(FRIEND, "/start");
    expect(out.some((s) => s.chat_id === ADMIN)).toBe(false);
  });

  test("only the admin can approve", async () => {
    await say(STRANGER, "/start");
    await tap(STRANGER, `acc:ok:${STRANGER}`);
    const row = db.query("SELECT status FROM users WHERE id = ?").get(STRANGER) as { status: string };
    expect(row.status).toBe("pending");
  });

  test("approval starts onboarding", async () => {
    const out = await tap(ADMIN, `acc:ok:${FRIEND}`);
    const toFriend = out.filter((s) => s.chat_id === FRIEND);
    expect(toFriend[0].text).toContain("Доступ открыт");
    expect(buttons(toFriend[1])).toEqual(["ob:lang:ru", "ob:lang:en"]);
  });
});

describe("onboarding", () => {
  test("language comes first and switches the bot language", async () => {
    const out = await tap(FRIEND, "ob:lang:en");
    const first = last(out).text!;
    expect(first).toContain("Let's get to know each other"); // greeting only once, before the first question
    expect(first).toContain("●○○○○○○○  1 of 8");
    expect(first).toContain("you are…");
    expect(buttons(last(out))).toEqual(["ob:sex:male", "ob:sex:female"]);
    // back to Russian for the rest of the scenario: restart the profile
    await say(FRIEND, "/profile");
    expect(last(await tap(FRIEND, "ob:lang:ru")).text).toContain("🙋 Начнём с простого: ты…");
  });

  test("bad numbers are rejected", async () => {
    await tap(FRIEND, "ob:sex:male");
    expect(last(await say(FRIEND, "abc")).text).toContain("от 14 до 100");
  });

  test("full profile gives a norm", async () => {
    await say(FRIEND, "28");
    await say(FRIEND, "180");
    await say(FRIEND, "80,5 кг");
    await tap(FRIEND, "ob:gym:4");
    await tap(FRIEND, "ob:activity:sedentary");
    const paceQ = last(await tap(FRIEND, "ob:goal:cut"));
    // 80.5 kg → safe 0.4–0.8 kg, recommendation 0.5 with its resulting kcal on the button
    expect(paceQ.text).toContain("0,4–0,8 кг");
    expect(paceQ.reply_markup?.inline_keyboard[0][0].text).toBe("−0,5 кг/нед → 1\u00a0960 ккал в день");
    expect(last(await say(FRIEND, "5 кг")).text).toContain("от 0,1 до 1,2");
    const tzQ = last(await say(FRIEND, "500 г"));
    expect(tzQ.text).toContain("сколько у тебя сейчас времени");
    expect(last(await say(FRIEND, "25:99")).text).toContain("Не понял время");
    // type the clock time of Athens right now
    const athens = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
    const normQ = last(await say(FRIEND, athens));
    // bmr 1795, ×1.4 = 2513, −550 = 1963 → 1960 → ±5% on a 50 grid
    expect(normQ.text).toContain("Рекомендую <b>1\u00a0850–2\u00a0050 ккал</b>");
    expect(buttons(normQ)).toEqual(["ob:norm:ok"]);
    expect(last(await say(FRIEND, "двадцать")).text).toContain("2000-2200");
    // own norm instead of the calculated one
    const out = await say(FRIEND, "2000-2200");
    expect(out[0].text).toContain("2\u00a0000–2\u00a0200 ккал в день");
    const row = db.query("SELECT tz, onboarding FROM users WHERE id = ?").get(FRIEND) as { tz: string; onboarding: string | null };
    expect(row).toEqual({ tz: "Europe/Athens", onboarding: null });
  });
});

describe("profile card", () => {
  const profileRow = () => db.query("SELECT profile, target, lang, onboarding FROM users WHERE id = ?").get(FRIEND) as {
    profile: string; target: string | null; lang: string; onboarding: string | null;
  };

  test("/profile shows the card with a button per field instead of starting over", async () => {
    const card = last(await say(FRIEND, "/profile"));
    expect(card.text).toContain("👤 <b>Профиль</b>");
    expect(card.text).toContain("Вес — 80,5 кг");
    expect(card.text).toContain("2 000–2 200 ккал</b> · своя");
    expect(buttons(card)).toEqual([
      "pf:edit:sex", "pf:edit:age", "pf:edit:height", "pf:edit:weight", "pf:edit:gym", "pf:edit:activity",
      "pf:edit:goal", "pf:edit:norm", "pf:edit:tz", "pf:edit:lang", "pf:meal-ui", "pf:redo",
    ]);
    expect(profileRow().onboarding).toBeNull();
  });

  test("edit one number field", async () => {
    const q = last(await tap(FRIEND, "pf:edit:weight"));
    expect(q.method).toBe("editMessageText");
    expect(q.text).toContain("Сколько весишь сейчас");
    expect(buttons(q)).toEqual(["pf:cancel"]);
    const card = last(await say(FRIEND, "82"));
    expect(card.text).toContain("Вес — 82 кг");
    expect(JSON.parse(profileRow().profile).weightKg).toBe(82);
    expect(profileRow().onboarding).toBeNull();
  });

  test("a new goal asks for the pace right after", async () => {
    await tap(FRIEND, "pf:edit:goal");
    let card = last(await tap(FRIEND, "ob:goal:maintain"));
    expect(card.text).toContain("Цель — Держать форму");
    await tap(FRIEND, "pf:edit:goal");
    const paceQ = last(await tap(FRIEND, "ob:goal:cut"));
    expect(paceQ.text).toContain("Сколько сбрасывать");
    card = last(await say(FRIEND, "0,5"));
    expect(card.text).toContain("Цель — Сбросить вес, −0,5 кг в неделю");
  });

  test("norm: back to the calculated one and to an own one again", async () => {
    const q = last(await tap(FRIEND, "pf:edit:norm"));
    expect(buttons(q)).toEqual(["ob:norm:ok", "pf:cancel"]);
    expect(last(await tap(FRIEND, "ob:norm:ok")).text).toContain("рассчитана по профилю");
    expect(profileRow().target).toBeNull();
    await tap(FRIEND, "pf:edit:norm");
    expect(last(await say(FRIEND, "2000-2200")).text).toContain("· своя");
  });

  test("language is changed only from its own button", async () => {
    await tap(FRIEND, "pf:edit:lang");
    expect(last(await tap(FRIEND, "ob:lang:en")).text).toContain("👤 <b>Profile</b>");
    await tap(FRIEND, "pf:edit:lang");
    expect(last(await tap(FRIEND, "ob:lang:ru")).text).toContain("👤 <b>Профиль</b>");
    expect(profileRow().lang).toBe("ru");
  });

  test("back returns to the card without changes", async () => {
    await tap(FRIEND, "pf:edit:age");
    const card = last(await tap(FRIEND, "pf:cancel"));
    expect(card.text).toContain("Возраст — 28");
    expect(profileRow().onboarding).toBeNull();
  });

  test("a command drops a half-done edit", async () => {
    await tap(FRIEND, "pf:edit:age");
    expect(profileRow().onboarding).not.toBeNull();
    await say(FRIEND, "/help");
    expect(profileRow().onboarding).toBeNull();
  });

  test("starting over keeps the language", async () => {
    const out = await tap(FRIEND, "pf:redo");
    const q = last(out).text!;
    expect(q).toContain("🙋 Начнём с простого: ты…");
    expect(q).toContain("1 из 8");
    expect(q).not.toContain("Давай познакомимся"); // no greeting when starting over
    // put the profile back as it was for the rest of the scenario
    await tap(FRIEND, "ob:sex:male");
    await say(FRIEND, "28");
    await say(FRIEND, "180");
    await say(FRIEND, "80,5");
    await tap(FRIEND, "ob:gym:4");
    await tap(FRIEND, "ob:activity:sedentary");
    await tap(FRIEND, "ob:goal:cut");
    await say(FRIEND, "0,5");
    await tap(FRIEND, "ob:tz:Europe/Athens");
    const done = await say(FRIEND, "2000-2200");
    expect(done[0].text).toContain("2 000–2 200 ккал в день");
    expect(profileRow().onboarding).toBeNull();
  });
});

describe("recognition failures", () => {
  const failures = [
    { lang: "ru", step: "parse", error: Object.assign(new Error("socket failed"), { code: "FailedToOpenSocket" }) },
    { lang: "ru", step: "pick", error: Object.assign(new Error("connection refused"), { code: "ConnectionRefused" }) },
    { lang: "en", step: "parse", error: new DOMException("Timed out", "TimeoutError") },
    { lang: "en", step: "pick", error: new Error("request failed", { cause: { code: "ECONNREFUSED" } }) },
  ] as const;

  for (const { lang, step, error } of failures) {
    test(`${lang}: a connection failure during ${step} asks to retry later without logging food`, async () => {
      const before = db.query("SELECT count(*) AS n FROM meals").get();
      const logged = spyOn(console, "error").mockImplementation(() => {});
      db.run("UPDATE users SET lang = ? WHERE id = ?", [lang, FRIEND]);
      llmFailure = { step, error };
      try {
        const out = await say(FRIEND, "Пуддинг 200 г");
        expect(out).toHaveLength(1);
        expect(last(out).text).toBe(lang === "ru"
          ? "Не удалось связаться с сервисом подсчёта. Ничего не записано. Отправь сообщение ещё раз чуть позже."
          : "Couldn't connect to the nutrition service. Nothing was logged. Send your message again a little later.");
        expect(db.query("SELECT count(*) AS n FROM meals").get()).toEqual(before);
        expect(db.query("SELECT name, text FROM events WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(FRIEND))
          .toEqual({ name: "failed", text: "Пуддинг 200 г" });
      } finally {
        llmFailure = null;
        db.run("UPDATE users SET lang = 'ru' WHERE id = ?", [FRIEND]);
        logged.mockRestore();
      }
    });
  }

  test("an invalid model response keeps the parsing error message", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    llmFailure = { step: "parse", error: new SyntaxError("Invalid JSON") };
    try {
      expect(last(await say(FRIEND, "Пуддинг 200 г")).text).toBe("Не получилось разобрать, попробуй ещё раз или переформулируй.");
    } finally {
      llmFailure = null;
      logged.mockRestore();
    }
  });
});

describe("food", () => {
  let mealId = 0;

  test("log a meal", async () => {
    const out = await say(FRIEND, "200г сырой курицы + орзо 50г");
    const card = last(out);
    expect(card.text).toMatch(/^(🍳|🍲|🍝|🌙) <b>(Завтрак|Обед|Ужин|Поздний перекус) записан<\/b> · \d\d:\d\d/); // one emoji: the meal by time
    expect(card.text).toContain("<b>Куриная грудка, сырая</b> · 200 г");
    expect(card.text).toMatch(/<code>[\d ]+ ккал · Б [\d, ]+ · Ж [\d, ]+ · У [\d, ]+<\/code>/);
    expect(card.text).not.toContain("Chicken"); // one language only
    expect(card.text).toContain("Сегодня:");
    mealId = Number(buttons(card)[0].split(":")[2]);
    // two products in one meal can be saved as a dish
    expect(buttons(card)).toEqual([`meal:edit:${mealId}`, `meal:del:${mealId}`, `meal:view:${mealId}:1`, `rc:${mealId}`]);
  });

  test("the model's DB pick is cached for everyone", () => {
    const n = (db.query("SELECT count(*) AS n FROM aliases").get() as { n: number }).n;
    expect(n).toBe(2);
  });

  test("correct the last meal", async () => {
    const out = await say(FRIEND, "курица была 250");
    expect(last(out).text).toContain("исправлен</b>");
    expect(last(out).text).toContain("<b>Куриная грудка, сырая</b> · 250 г");
  });

  test("the meal typed again after «Изменить вес или продукты» fixes that entry, not a second copy", async () => {
    const meals = () => (db.query("SELECT count(*) AS n FROM meals WHERE user_id = ?").get(FRIEND) as { n: number }).n;
    const before = meals();
    await tap(FRIEND, `meal:fix:${mealId}`);
    const card = last(await say(FRIEND, "200г сырой курицы, орзо 60г, сыр 40 г"));
    expect(card.text).toContain("исправлен</b>");
    expect(meals()).toBe(before);
    expect(card.text).toContain("<b>Куриная грудка, сырая</b> · 200 г");
    expect(card.text).toContain("<b>Орзо, сухое</b> · 60 г");
    expect(card.text).toContain("<b>Сыр</b> · 40 г");
    const items = JSON.parse((db.query("SELECT items FROM meals WHERE id = ?").get(mealId) as { items: string }).items);
    expect(items).toHaveLength(3);
    // the parser was told which entry is being fixed
    expect(lastParseSystem).toContain("the user is fixing an entry");
    expect(lastParseSystem).toContain("- Куриная грудка, сырая · 250 g");
  });

  describe("«Изменить вес или продукты» waits for one message, 10 minutes at most, and can be cancelled", () => {
    const meals = () => (db.query("SELECT count(*) AS n FROM meals WHERE user_id = ?").get(FRIEND) as { n: number }).n;
    const pending = () => (db.query("SELECT pending_edit_meal AS p FROM users WHERE id = ?").get(FRIEND) as { p: number | null }).p;
    const answered = () => sent.filter((s) => s.method === "answerCallbackQuery").map((s) => (s as { text?: string }).text);

    test("the hint has «Отмена»; after it the next meal is a new entry", async () => {
      const hint = last(await tap(FRIEND, `meal:fix:${mealId}`));
      expect(hint.text).toContain("Напиши, что поправить");
      expect(buttons(hint)).toEqual([`fixno:${mealId}`]);
      expect(hint.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Отмена"]);
      const out = await tap(FRIEND, `fixno:${mealId}`);
      expect(last(out).text).toBe("Хорошо, запись не меняю.");
      expect(pending()).toBeNull();
      const before = meals();
      expect(last(await say(FRIEND, "200г сырой курицы + орзо 50г")).text).toContain("записан</b>");
      expect(meals()).toBe(before + 1);
      expect(lastParseSystem).not.toContain("the user is fixing an entry");
      db.run("DELETE FROM meals WHERE id = (SELECT max(id) FROM meals)");
    });

    test("«Отмена» after the fix was used only removes the button", async () => {
      await tap(FRIEND, `meal:fix:${mealId}`);
      await say(FRIEND, "200г сырой курицы, орзо 60г, сыр 40 г");
      const out = await tap(FRIEND, `fixno:${mealId}`);
      expect(answered()).toEqual(["Уже не жду исправления"]);
      expect(out.some((s) => s.method === "editMessageText")).toBe(false);
    });

    test("a message after 10 minutes is a new meal, not part of the old one", async () => {
      await tap(FRIEND, `meal:fix:${mealId}`);
      db.run("UPDATE users SET pending_edit_at = ? WHERE id = ?", [Date.now() - 11 * 60_000, FRIEND]);
      const before = meals();
      expect(last(await say(FRIEND, "200г сырой курицы + орзо 50г")).text).toContain("записан</b>");
      expect(meals()).toBe(before + 1);
      expect(pending()).toBeNull();
      db.run("DELETE FROM meals WHERE id = (SELECT max(id) FROM meals)");
    });
  });

  test("info is not logged until the button is pressed", async () => {
    const before = (db.query("SELECT count(*) AS n FROM meals").get() as { n: number }).n;
    const out = await say(FRIEND, "сколько в банане?");
    expect(last(out).text).toContain("🔎 <b>Справка · не записано</b>");
    expect((db.query("SELECT count(*) AS n FROM meals").get() as { n: number }).n).toBe(before);
    const logged = await tap(FRIEND, buttons(last(out))[0]);
    expect(last(logged).text).toContain("записан</b>");
    expect((db.query("SELECT count(*) AS n FROM meals").get() as { n: number }).n).toBe(before + 1);
    // pressing it twice does not log twice
    await tap(FRIEND, buttons(last(out))[0]);
    expect((db.query("SELECT count(*) AS n FROM meals").get() as { n: number }).n).toBe(before + 1);
  });

  describe("label values typed with the food", () => {
    test("count right away and ask to save, in one message", async () => {
      const out = await say(FRIEND, "творожный сыр 120г, 116 ккал Б 6 Ж 7 У 5 на 100г");
      expect(out).toHaveLength(1);
      const card = out[0];
      expect(card.text).toContain("записан</b>");
      expect(card.text).toContain("<code>139 ккал"); // 120 g × 116, not the database value
      expect(card.text).toContain("<b>Сохранить это для «Творожный сыр» на будущее?</b>");
      const [save, skip] = buttons(card);
      expect(save).toMatch(/^pd:save:\d+$/);
      await tap(FRIEND, skip);
    });

    test("values the reader cannot use: the entry is logged by the database as usual", async () => {
      const card = last(await say(FRIEND, "творожный сыр 100г, на упаковке 1 состав"));
      expect(card.text).toContain("записан</b>");
      expect(card.text).not.toContain("Сохранить это");
      expect(buttons(card)[0]).toMatch(/^meal:edit:\d+$/);
    });

    test("values for a food already logged point to its 🏷 button", async () => {
      const out = await say(FRIEND, "а у творожного сыра белки 10 жиры 22 углеводы 2");
      expect(out).toHaveLength(1);
      expect(out[0].text).toContain("КБЖУ продукта меняется отдельно");
      expect(buttons(out[0])[0]).toMatch(/^mi:\d+:0:x$/);
    });

    test("an edit with values: the edit is applied, then 🏷 for the values", async () => {
      const out = await say(FRIEND, "добавь банан 120г, а у сыра Б 10 Ж 22 У 2");
      expect(out).toHaveLength(2);
      expect(out[0].text).toContain("исправлен</b>");
      expect(out[0].text).toContain("<b>Банан</b>");
      expect(out[1].text).toBe("КБЖУ продукта меняется отдельно — нажми на него:");
      expect(out[1].reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["🏷 КБЖУ · Творожный сыр", "🏷 КБЖУ · Банан"]);
    });
  });

  test("someone else cannot delete my meal", async () => {
    await tap(ADMIN, `meal:del:${mealId}`);
    expect(db.query("SELECT id FROM meals WHERE id = ?").get(mealId)).not.toBeNull();
  });

  test("delete", async () => {
    const out = await tap(FRIEND, `meal:del:${mealId}`);
    expect(last(out).text).toContain("Удалено");
    expect(db.query("SELECT id FROM meals WHERE id = ?").get(mealId)).toBeNull();
  });

  test("weight updates the profile", async () => {
    const out = await say(FRIEND, "вес 79,5");
    expect(last(out).text).toContain("79,5 кг");
    const p = JSON.parse((db.query("SELECT profile FROM users WHERE id = ?").get(FRIEND) as { profile: string }).profile);
    expect(p.weightKg).toBe(79.5);
  });

  test("other messages get a canned answer", async () => {
    expect(last(await say(FRIEND, "напиши стих")).text).toContain("Я понимаю только еду");
  });

  test("today view", async () => {
    const today = last(await say(FRIEND, "/today"));
    expect(today.text).toContain("Банан");
    expect(today.text).toMatch(/Белки — <b>\d+<\/b> из 159 г/); // protein target follows the new weight: 79.5 × 2
    expect(today.text).not.toContain("<pre>"); // Telegram shows <pre> as a code block with a "copy" header
  });

  describe("/week is a picture", () => {
    const photo = () => sent.find((s) => s.method === "sendPhoto");
    let day = "";

    test("light by default, with the days as copyable text in the caption", async () => {
      svgs.length = 0;
      await say(FRIEND, "/week");
      const p = photo()!;
      expect(p.caption).toContain("📆 <b>Неделя · ");
      // every logged day with its macros, inside a quote that opens on tap
      expect(p.caption).toContain("🎯 Норма: 2 000–2 200 ккал");
      expect(p.caption).toMatch(/<blockquote expandable>[^]*· сегодня — [\d ]+ ккал · Б \d+ · Ж \d+ · У \d+/);
      expect(p.caption!.length).toBeLessThan(1024);
      expect(svgs[0]).toContain('fill="#FFFFFF"');
      const [btn] = buttons(p);
      expect(btn).toMatch(/^wk:theme:dark:\d{4}-\d{2}-\d{2}$/);
      day = btn.slice(-10);
      expect(p.reply_markup!.inline_keyboard[0][0].text).toBe("🌙 Тёмная тема");
    });

    test("the theme button redraws the picture in place and is remembered", async () => {
      svgs.length = 0;
      await tap(FRIEND, `wk:theme:dark:${day}`);
      const edit = sent.find((s) => s.method === "editMessageMedia")!;
      expect(edit.media!.caption).toContain("<blockquote expandable>");
      expect(svgs[0]).toContain('fill="#18191C"');
      expect(buttons(edit)).toEqual([`wk:theme:light:${day}`]);

      svgs.length = 0;
      await say(FRIEND, "/week");
      expect(svgs[0]).toContain('fill="#18191C"');
      expect(photo()!.reply_markup!.inline_keyboard[0][0].text).toBe("☀️ Светлая тема");
    });

    test("falls back to text when the picture cannot be drawn", async () => {
      renderFails = true;
      try {
        const week = last(await say(FRIEND, "/week")).text!;
        expect(week).toContain("<b>Норма:</b> 2\u00a0000–2\u00a0200 ккал");
        expect(week).toMatch(/· сегодня — <b>[\d ]+<\/b> ккал\n<i>\s+Б \d+ · Ж \d+ · У \d+<\/i>/);
        expect(week).not.toContain("<pre>");
      } finally {
        renderFails = false;
      }
    });
  });

  describe("day screen: /today opens and deletes meals in place", () => {
    let id = 0;
    let day = "";
    const answered = () => sent.filter((s) => s.method === "answerCallbackQuery").map((s) => (s as { text?: string }).text);

    test("a button per meal under /today", async () => {
      const info = last(await say(FRIEND, "сколько в банане?"));
      id = Number(buttons(last(await tap(FRIEND, buttons(info)[0])))[0].split(":")[2]);
      day = (db.query("SELECT day FROM meals WHERE id = ?").get(id) as { day: string }).day;
      const today = last(await say(FRIEND, "/today"));
      const button = today.reply_markup!.inline_keyboard.flat().find((b) => b.callback_data === `dv:${id}:${day}`);
      expect(button?.text).toMatch(/^(🍳|🍲|🍝|🌙) \d\d:\d\d Банан · \d+$/);
    });

    test("a meal opens as its card in the same message", async () => {
      const card = last(await tap(FRIEND, `dv:${id}:${day}`));
      expect(card.method).toBe("editMessageText");
      expect(card.text).toContain("<b>Банан</b>");
      expect(buttons(card)).toEqual([`dv:e:${id}:${day}`, `dv:d:${id}:${day}`, `meal:view:${id}:1:${day}`, `dv:day:${day}`]);
      expect(card.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Изменить", "Удалить", "КБЖУ на 100 г", "← К дню"]);
    });

    test("«Изменить» keeps the way back to the day", async () => {
      const menu = last(await tap(FRIEND, `dv:e:${id}:${day}`));
      expect(menu.text).not.toContain("Выбери продукт");
      expect(menu.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toContain("Количество/Вес");
      const back = last(await tap(FRIEND, labeled(menu, "← Назад")));
      expect(buttons(back)).toContain(`dv:day:${day}`);
    });

    test("«← К дню» shows the day again", async () => {
      const back = last(await tap(FRIEND, `dv:day:${day}`));
      expect(back.method).toBe("editMessageText");
      expect(back.text).toContain("Приёмы пищи");
      expect(buttons(back)).toContain(`dv:${id}:${day}`);
    });

    test("someone else's button does nothing to my meal", async () => {
      await tap(ADMIN, `dv:d:${id}:${day}`);
      expect(db.query("SELECT id FROM meals WHERE id = ?").get(id)).not.toBeNull();
    });

    test("«Удалить» removes the entry and offers undo and the way back to the day", async () => {
      const out = await tap(FRIEND, `dv:d:${id}:${day}`);
      expect(db.query("SELECT id FROM meals WHERE id = ?").get(id)).toBeNull();
      expect(buttons(last(out))).toContain(`dv:day:${day}`);
      expect(labeled(last(out), "Отменить изменение")).toMatch(/^ux:/);
    });

    test("a stale button of a deleted meal just refreshes the day", async () => {
      const out = await tap(FRIEND, `dv:${id}:${day}`);
      expect(answered()).toEqual(["Эта запись уже удалена"]);
      expect(last(out).text).toContain("Приёмы пищи");
    });
  });

  test("long meal names are cut on the button, time and kcal stay", () => {
    const items = [{ label: "Куриная грудка, сырая" }, { label: "Орзо, сухое" }] as MealItem[];
    const text = mealButton("ru", { items, total: { kcal: 610 }, time: "13:15" } as Meal & { time: string });
    expect(text).toBe("🍲 13:15 Куриная грудка, сырая… · 610");
  });

  describe("own products", () => {
    const store = () => createStore(bunSql(db));
    const products = () => db.query("SELECT name, kind, per100, units, state FROM products WHERE user_id = ? ORDER BY id").all(FRIEND) as {
      name: string; kind: string; per100: string | null; units: string; state: string;
    }[];
    const kcalOf = (text: string) => Number(text.match(/Итого: ([\d ]+) ккал/)?.[1].replace(/\D/g, "") ?? NaN);
    const firstItemKcal = (text: string) => Number(text.match(/<code>≈?([\d ]+) ккал/)?.[1].replace(/\D/g, "") ?? NaN);
    let tvorogMeal = 0;

    test("«Изменить» opens the only product and retains adding food", async () => {
      const card = last(await say(FRIEND, "творог 200г"));
      tvorogMeal = Number(buttons(card)[0].split(":")[2]);
      const menu = last(await tap(FRIEND, `meal:edit:${tvorogMeal}`));
      expect(menu.method).toBe("editMessageText");
      expect(menu.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["КБЖУ", "Количество/Вес", "Добавить продукт", "Удалить", "← Назад"]);
      expect(buttons(menu).some((b) => b.startsWith("meal:fix:"))).toBe(false);
    });

    test("macros typed into «Изменить вес или продукты» point to the 🏷 button", async () => {
      await tap(FRIEND, `meal:fix:${tvorogMeal}`);
      const hint = last(await say(FRIEND, "бжу 10/22/2")); // the parser sees no edit in it
      expect(hint.text).toContain("Здесь меняются только вес и продукты");
      expect(hint.text).toContain("КБЖУ продукта меняется отдельно");
      expect(buttons(hint)).toEqual([`mi:${tvorogMeal}:0:x`]);
      expect((db.query("SELECT pending_edit_meal AS p FROM users WHERE id = ?").get(FRIEND) as { p: number | null }).p).toBeNull();
      // the hint's buttons go away once a product is picked
      const picked = await tap(FRIEND, `mi:${tvorogMeal}:0:x`);
      expect(buttons(picked.find((s) => s.method === "editMessageReplyMarkup"))).toEqual([]);
      expect(last(picked).text).toContain("<b>Творог</b> — напиши значения с упаковки");
      db.run("UPDATE users SET pending_input = NULL WHERE id = ?", [FRIEND]);
    });

    test("label values for one product: applied to this entry, «Только сейчас» saves nothing", async () => {
      const ask = last(await tap(FRIEND, `mi:${tvorogMeal}:0`));
      expect(ask.text).toContain("<b>Творог</b> — напиши значения с упаковки");
      const card = last(await say(FRIEND, "в 100 г: 120 ккал Б 20 Ж 5 У 3"));
      expect(card.text).toContain("Творог");
      expect(firstItemKcal(card.text!)).toBe(240); // 200 g × 120
      const [save, skip] = buttons(card);
      expect(save).toMatch(/^pd:save:\d+$/);
      expect(card.text).toContain("<b>Сохранить это для «Творог» на будущее?</b>");
      expect(card.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["✅ Да, всегда считать так", "Нет, только в этой записи"]);
      expect(card.text).not.toContain("по сохранённым данным"); // not saved (yet)
      await tap(FRIEND, skip);
      expect(products()).toEqual([]);
      const meal = db.query("SELECT kcal FROM meals WHERE id = ?").get(tvorogMeal) as { kcal: number };
      expect(meal.kcal).toBe(240);
    });

    test("nothing readable in the answer: the bot says what it needs", async () => {
      await tap(FRIEND, `mi:${tvorogMeal}:0`);
      expect(last(await say(FRIEND, "не знаю")).text).toContain("Не нашёл ни КБЖУ, ни веса");
    });

    test("numbers that do not add up get a warning", async () => {
      await tap(FRIEND, `mi:${tvorogMeal}:0`);
      expect(last(await say(FRIEND, "в 100 г: 120 ккал Б 20 Ж 5 У 30")).text).toContain("Цифры не сходятся");
    });

    test("«Запомнить как мой» saves it, and the next «творог» uses it instead of the database", async () => {
      await tap(FRIEND, `mi:${tvorogMeal}:0`);
      const card = last(await say(FRIEND, "в 100 г: 120 ккал Б 20 Ж 5 У 3"));
      const out = await tap(FRIEND, buttons(card)[0]);
      expect(last(out).text).toContain("💾 Сохранил «Творог»: 120 ккал · Б 20 · Ж 5 · У 3 на 100 г");
      expect(out.find((m) => m.method === "editMessageText")?.text).toContain("<i>по сохранённым данным</i>");
      expect(products().map((p) => p.name)).toEqual(["Творог"]);
      const aliasesBefore = (db.query("SELECT count(*) AS n FROM aliases").get() as { n: number }).n;
      const next = last(await say(FRIEND, "творог 200г"));
      expect(firstItemKcal(next.text!)).toBe(240);
      // own products never teach the shared cache other users rely on
      expect((db.query("SELECT count(*) AS n FROM aliases").get() as { n: number }).n).toBe(aliasesBefore);
    });

    test("another user does not get my products", async () => {
      expect(await store().products(ADMIN)).toEqual([]);
      expect(await personalSource(store(), ADMIN).all()).toEqual([]);
      expect((await personalSource(store(), FRIEND).all()).map((p) => p.name)).toEqual(["Творог"]);
    });

    test("«запомни: …» for the same food replaces the saved one: one saved product per food", async () => {
      const out = last(await say(FRIEND, "запомни: творог Простоквашино 5% — 121 ккал Б 18 Ж 5 на 100г, пачка 180г"));
      // (121 − 4×18 − 9×5) / 4 = 1
      expect(out.text).toContain("💾 Заменил «Творог» на «Творог Простоквашино 5%»: 121 ккал · Б 18 · Ж 5 · У 1 на 100 г · 1 уп. = 180 г");
      expect(products().map((p) => p.name)).toEqual(["Творог Простоквашино 5%"]);
    });

    test("a counted pack uses my pack weight", async () => {
      const card = last(await say(FRIEND, "полпачки творога"));
      expect(card.text).toContain("<b>Творог Простоквашино 5%</b> · 0,5 уп. · 90 г");
      expect(firstItemKcal(card.text!)).toBe(109); // 90 g × 121
    });

    test("the macro menu hides database switching; old callbacks and saved-data choices remain compatible", async () => {
      const card = last(await say(FRIEND, "творог 200г"));
      const mealId = Number(buttons(card)[0].split(":")[2]);
      const edit = last(await tap(FRIEND, `meal:edit:${mealId}`));
      const macros = last(await tap(FRIEND, labeled(edit, "КБЖУ")));
      expect(macros.reply_markup?.inline_keyboard.flat().map((b) => b.text)).not.toContain("Считать по общей базе");
      const switched = last(await tap(FRIEND, `alt:s:${mealId}:0:0`));
      expect(switched.text).toContain("<b>Творог</b> · 200 г");
      expect(switched.text).not.toContain("по сохранённым данным");
      const menu = last(await tap(FRIEND, labeled(switched, "Изменить")));
      const values = (await tap(FRIEND, labeled(menu, "КБЖУ"))).find((s) => s.reply_markup?.inline_keyboard?.some((r) => r.some((b) => b.text === "Считать по моим данным")))!;
      const back = last(await tap(FRIEND, labeled(values, "Считать по моим данным")));
      expect(back.text).toContain("<b>Творог Простоквашино 5%</b>");
      expect(back.text).toContain("по сохранённым данным");
    });

    test("saving the same name again updates the product, past entries keep their values", async () => {
      const before = (db.query("SELECT kcal FROM meals WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET 1").get(FRIEND) as { kcal: number }).kcal;
      const out = last(await say(FRIEND, "запомни: творог Простоквашино 5% — 130 ккал Б 20 Ж 5 на 100г"));
      expect(out.text).toContain("💾 Обновил «Творог Простоквашино 5%»");
      expect(out.text).toContain("1 уп. = 180 г"); // the pack weight from before is kept
      expect(products().filter((p) => p.name === "Творог Простоквашино 5%")).toHaveLength(1);
      const after = (db.query("SELECT kcal FROM meals WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET 1").get(FRIEND) as { kcal: number }).kcal;
      expect(after).toBe(before);
    });

    test("eggs: only my piece weight is saved, nutrition still comes from the database", async () => {
      expect(last(await say(FRIEND, "мои яйца по 60г")).text).toContain("💾 Сохранил «Яйцо»: 1 шт = 60 г");
      const card = last(await say(FRIEND, "2 яйца"));
      expect(card.text).toContain("<b>Яйцо</b> · 2 шт · 120 г");
      expect(firstItemKcal(card.text!)).toBeGreaterThan(150); // ≈ 143 kcal/100 g × 120 g
      expect(card.text).not.toContain("≈"); // exact database values, only the weight is mine
    });

    test("label for dry pasta, eaten boiled: converted by the database dry→cooked ratio", async () => {
      await say(FRIEND, "запомни: макароны Barilla 350 ккал Б 12 Ж 1,5 У 70 на 100г");
      const p = products().find((x) => x.name === "Макароны Barilla")!;
      expect(p.state).toBe("dry"); // label values are for the product as sold
      const card = last(await say(FRIEND, "200г варёных макарон Barilla"));
      const kcal = firstItemKcal(card.text!);
      expect(kcal).toBeGreaterThan(250); // not 700: about 0.43 of the dry value
      expect(kcal).toBeLessThan(350);
      expect(card.text).toContain("≈");
    });

    test("values per piece without a weight: counted in pieces", async () => {
      expect(last(await say(FRIEND, "запомни: протеиновый батончик 210 ккал Б 20 Ж 8 У 15 за штуку")).text).toContain("значения на 1 шт");
      const card = last(await say(FRIEND, "протеиновый батончик"));
      expect(card.text).toContain("<b>Протеиновый батончик</b> · 1 шт\n");
      expect(firstItemKcal(card.text!)).toBe(210);
    });

    test("a dish from one message, then logged by its name as one serving", async () => {
      const saved = last(await say(FRIEND, "запомни блюдо мой коктейль: 30г протеина, 300мл молока"));
      expect(saved.text).toMatch(/💾 Сохранил блюдо «Мой коктейль»: порция 330 г · [\d\u00a0]+ ккал/);
      const servingKcal = Number(saved.text!.match(/порция 330 г · ([\d ]+) ккал/)![1].replace(/\D/g, ""));
      const card = last(await say(FRIEND, "мой коктейль"));
      expect(card.text).toContain("<b>Мой коктейль</b> · 1 порц. · 330 г");
      expect(kcalOf(card.text!)).toBe(servingKcal);
    });

    test("a dish without a name: the bot asks for one", async () => {
      expect(last(await say(FRIEND, "запомни блюдо: овсянка 50г и банан 120г")).text).toContain("Как назвать блюдо?");
      expect(last(await say(FRIEND, "Мой завтрак")).text).toContain("💾 Сохранил блюдо «Мой завтрак»: порция 170 г");
    });

    test("«💾 Сохранить как блюдо» under a meal of several products", async () => {
      const card = last(await say(FRIEND, "200г сырой курицы + орзо 50г"));
      const rc = buttons(card).find((b) => b.startsWith("rc:"))!;
      expect(last(await tap(FRIEND, rc)).text).toContain("Как назвать блюдо?");
      expect(last(await say(FRIEND, "Курица с орзо")).text).toContain("💾 Сохранил блюдо «Курица с орзо»: порция 250 г");
      expect(products().find((p) => p.name === "Курица с орзо")?.kind).toBe("recipe");
    });

    test("/products lists products and dishes and deletes them", async () => {
      const list = last(await say(FRIEND, "/products"));
      expect(list.text).toContain("💾 <b>Сохранённые продукты и блюда</b>");
      expect(list.text).toContain("<b>Мой коктейль</b> · <i>блюдо</i>");
      const opened = last(await tap(FRIEND, labeled(list, "Яйцо")));
      const after = last(await tap(FRIEND, labeled(opened, "Удалить")));
      expect(after.text).toContain("Удалено");
      expect(products().some((p) => p.name === "Яйцо")).toBe(false);
    });

    test("«яйцо 6 белка» on 2 eggs: per piece, using this entry's piece weight", async () => {
      const card = last(await say(FRIEND, "2 яйца"));
      const mealId = Number(buttons(card)[0].split(":")[2]);
      await tap(FRIEND, `mi:${mealId}:0`);
      // a made-up weight is not applied: the bot says it found nothing instead of an "updated" card
      expect(last(await say(FRIEND, "яйцко 6 белкоу")).text).toContain("Не нашёл ни КБЖУ, ни веса");
      await tap(FRIEND, `mi:${mealId}:0`);
      const fixed = last(await say(FRIEND, "яйцо 6 белка"));
      expect(fixed.text).toMatch(/<code>≈\d+ ккал · Б 12 ·/); // 2 eggs × 6 g protein
    });

    test("«1 шт=23 г» for «4 ломтика» of bread: 4 × 23 g, and the saved slice weight is used next time", async () => {
      const card = last(await say(FRIEND, "хлеб тостовый 4 ломтика"));
      const mealId = Number(buttons(card)[0].split(":")[2]);
      await tap(FRIEND, `mi:${mealId}:0`);
      const fixed = last(await say(FRIEND, "В 100 граммах: б 7.8 ж 1.4 у 49\n1 шт=23 г"));
      expect(fixed.text).toContain("<b>Хлеб тостовый</b> · 4 ломт. · 92 г");
      const save = buttons(fixed).find((b) => b.startsWith("pd:save:"))!;
      expect(last(await tap(FRIEND, save)).text).toContain("1 ломт. = 23 г");
      expect(last(await say(FRIEND, "хлеб тостовый 4 ломтика")).text).toContain("<b>Хлеб тостовый</b> · 4 ломт. · 92 г");
    });

    test("«одно печенье 12 грамм» right after 🏷 for «Печенье» asks if it is the piece weight", async () => {
      const card = last(await say(FRIEND, "печенье 3 шт"));
      const mealId = Number(buttons(card)[0].split(":")[2]);
      await tap(FRIEND, `mi:${mealId}:0`);
      await say(FRIEND, "в 100 г: 450 ккал Б 6 Ж 20 У 60");
      const meals = () => (db.query("SELECT count(*) AS n FROM meals WHERE user_id = ?").get(FRIEND) as { n: number }).n;
      const before = meals();
      const ask = last(await say(FRIEND, "одно печенье 12 грамм"));
      expect(ask.text).toBe("Это вес одной штуки «Печенье» — 12 г?");
      expect(ask.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toEqual(["Да, запомнить вес", "Нет, записать как еду"]);
      const [yes, no] = buttons(ask);
      expect(yes).toBe(`pw:${mealId}:0:12`);
      expect(meals()).toBe(before); // nothing logged yet
      const fixed = last(await tap(FRIEND, yes));
      expect(fixed.text).toContain("<b>Печенье</b> · 3 шт · 36 г");
      expect(fixed.text).toContain("Сохранить это для «Печенье» на будущее?");
      expect(meals()).toBe(before);
      // «Нет» logs it as food after all
      await tap(FRIEND, `mi:${mealId}:0`);
      await say(FRIEND, "в 100 г: 450 ккал Б 6 Ж 20 У 60");
      const again = last(await say(FRIEND, "одно печенье 12 грамм"));
      expect(last(await tap(FRIEND, buttons(again)[1])).text).toContain("записан</b>");
      expect(meals()).toBe(before + 1);
    });

    test("the piece-weight question comes only right after 🏷: later the same words are food", async () => {
      const card = last(await say(FRIEND, "печенье 3 шт"));
      const mealId = Number(buttons(card)[0].split(":")[2]);
      await tap(FRIEND, `mi:${mealId}:0`);
      await say(FRIEND, "в 100 г: 450 ккал Б 6 Ж 20 У 60");
      db.run("UPDATE users SET recent_info = json_set(recent_info, '$.at', ?) WHERE id = ?", [Date.now() - 11 * 60_000, FRIEND]);
      expect(last(await say(FRIEND, "одно печенье 12 грамм")).text).toContain("записан</b>");
      // and only for the very next message
      await tap(FRIEND, `mi:${mealId}:0`);
      await say(FRIEND, "в 100 г: 450 ккал Б 6 Ж 20 У 60");
      await say(FRIEND, "сколько в банане?");
      expect(last(await say(FRIEND, "одно печенье 12 грамм")).text).toContain("записан</b>");
    });

    test("spoons and millilitres are shown as written", async () => {
      const card = last(await say(FRIEND, "две ложки кукурузы, 300мл молока"));
      expect(card.text).toContain("<b>Кукуруза</b> · 2 ст. л. · ≈30 г");
      expect(card.text).toContain("<b>Молоко</b> · 300 мл");
    });

    test("/help explains how to save a product and a dish", async () => {
      const help = last(await say(FRIEND, "/help")).text!;
      expect(help).toContain("/products — сохранённые продукты и блюда");
      expect(help).toContain("«💾 Сохранить как блюдо»");
      expect(help).toContain("запомни блюдо");
    });

    test("a command drops a pending question", async () => {
      await tap(FRIEND, `mi:${tvorogMeal}:0`);
      await say(FRIEND, "/help");
      expect((db.query("SELECT pending_input FROM users WHERE id = ?").get(FRIEND) as { pending_input: string | null }).pending_input).toBeNull();
    });
  });

  describe("pasted recipes", () => {
    const kcalOf = (text: string) => Number(text.match(/Итого: ([\d\s]+) ккал/)?.[1].replace(/\D/g, "") ?? NaN);
    let cinnabon = 0;

    test("a recipe is not logged: the whole batch with its ingredients folded, then «сколько порций?»", async () => {
      const before = (db.query("SELECT count(*) AS n FROM meals WHERE user_id = ?").get(FRIEND) as { n: number }).n;
      const card = last(await say(FRIEND, CINNABON));
      expect(card.text).toContain("📖 <b>Рецепт: Синнабоны</b>");
      expect(card.text).toContain("На весь рецепт · 1\u00a0039 г");
      expect(card.text).toContain("<blockquote expandable>Состав (5):\nМука пшеничная · 600 г ·");
      expect(card.text).toContain("Сколько порций или штук получилось?");
      expect(card.reply_markup!.inline_keyboard[0][0].text).toBe("✅ 12, как в рецепте");
      expect(buttons(card)[0]).toMatch(/^rs:\d+:12$/);
      expect((db.query("SELECT count(*) AS n FROM meals WHERE user_id = ?").get(FRIEND) as { n: number }).n).toBe(before);
    });

    test("12 servings: the dish is saved per serving and per piece, then «записать сейчас?»", async () => {
      const card = last(await say(FRIEND, CINNABON));
      const out = last(await tap(FRIEND, buttons(card)[0]));
      expect(out.text).toMatch(/💾 Сохранил блюдо «Синнабоны»: 12 порц\. по 87 г\.\nОдна порция — <b>[\d\s]+ ккал<\/b>/);
      const pid = Number(buttons(out)[0].split(":")[1]);
      expect(buttons(out)).toEqual([`rl:${pid}:1`, `rl:${pid}:2`, `rl:${pid}:3`, `rl:${pid}:12`, `rl:${pid}:0`]);
      const p = db.query("SELECT kind, units FROM products WHERE id = ?").get(pid) as { kind: string; units: string };
      expect(p.kind).toBe("recipe");
      expect(JSON.parse(p.units)).toEqual([{ key: "serving", grams: 87 }, { key: "piece", grams: 87 }]);
      cinnabon = Number(out.text!.match(/Одна порция — <b>([\d\s]+) ккал/)![1].replace(/\D/g, ""));
      // log two of them
      const meal = last(await tap(FRIEND, `rl:${pid}:2`));
      expect(meal.text).toContain("<b>Синнабоны</b> · 2 порц. · 174 г");
      expect(Math.abs(kcalOf(meal.text!) - 2 * cinnabon)).toBeLessThanOrEqual(1);
    });

    test("«Не записывать» only removes the question", async () => {
      const card = last(await say(FRIEND, CINNABON));
      const out = last(await tap(FRIEND, buttons(card)[0]));
      const none = buttons(out).find((b) => b.endsWith(":0"))!;
      const after = await tap(FRIEND, none);
      expect(after.map((x) => x.method)).toEqual(["editMessageReplyMarkup"]);
    });

    test("no title: the number is typed, then the bot asks for a name", async () => {
      const card = last(await say(FRIEND, SYRNIKI));
      expect(card.text).toContain("📖 <b>Рецепт</b>");
      expect(card.reply_markup!.inline_keyboard[0][0].text).toBe("1"); // nothing from the recipe to suggest
      expect(last(await say(FRIEND, "6 шт")).text).toContain("Как назвать блюдо?");
      const saved = last(await say(FRIEND, "Сырники"));
      expect(saved.text).toContain("💾 Сохранил блюдо «Сырники»: 6 порц. по 90 г");
      expect(saved.text).toContain("Записать сейчас?");
    });

    test("anything but a number after «сколько порций?» is a new message", async () => {
      await say(FRIEND, SYRNIKI);
      const card = last(await say(FRIEND, "творог 200г"));
      expect(card.text).toMatch(/записан/);
      expect((db.query("SELECT pending_input FROM users WHERE id = ?").get(FRIEND) as { pending_input: string | null }).pending_input).toBeNull();
    });

    test("low-calorie foods stay in ingredient order and spices stay one item", async () => {
      const card = last(await say(FRIEND, "курица 100г, соль перец паприка, лук, чеснок, картошка"));
      expect(card.text).not.toContain("Мелочи");
      const meal = db.query("SELECT items FROM meals WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(FRIEND) as { items: string };
      const items = JSON.parse(meal.items) as MealItem[];
      expect(items).toHaveLength(5);
      expect(items.filter((i) => i.label === "Специи")).toHaveLength(1);
      const displayed = [...card.text!.matchAll(/<b>([^<]+)<\/b> · (?:≈)?\d+ (?:г|шт)/g)].map((m) => m[1]);
      expect(displayed).toEqual(items.map((i) => i.label));
    });
  });

  test("an explicitly listed dish composition keeps every ingredient separately editable", async () => {
    const card = last(await say(FRIEND, "бутер ветчина сыр хлеб"));
    const mealId = Number(labeled(card, "Изменить").split(":")[2]);
    const stored = db.query("SELECT items FROM meals WHERE id = ?").get(mealId) as { items: string };
    const labels = JSON.parse(stored.items).map((i: MealItem) => i.label) as string[];
    expect(labels).toHaveLength(3);
    expect(labels[0]).toBe("Ветчина");
    expect(labels[1]).toBe("Сыр");
    expect(labels[2]).toStartWith("Хлеб"); // an existing personal bread can supply its name
    const before = llmCalls;
    for (const label of labels) {
      const menu = last(await tap(FRIEND, labeled(card, "Изменить")));
      const ingredientButtons = menu.reply_markup!.inline_keyboard.flat().filter((b) => labels.some((name) => b.text.startsWith(`${name} ·`)));
      expect(ingredientButtons).toHaveLength(3);
      const ingredient = ingredientButtons.find((b) => b.text.startsWith(`${label} ·`))!;
      const product = last(await tap(FRIEND, ingredient.callback_data));
      expect(product.text).toContain(`<b>${label}</b>`);
      expect(product.reply_markup!.inline_keyboard.flat().map((b) => b.text)).toContain("Количество/Вес");
    }
    expect(llmCalls).toBe(before);
  });

  test("daily limit", async () => {
    // as if 1000 messages were already sent today
    db.run("UPDATE usage SET messages = 1000 WHERE user_id = ?", [FRIEND]);
    const before = llmCalls;
    expect(last(await say(FRIEND, "напиши стих")).text).toContain("лимит в 1000 сообщений");
    expect(llmCalls).toBe(before);
  });
});

describe("the admin's hidden /stats", () => {
  test("for anyone else /stats is an unknown command and is nowhere in /help", async () => {
    const help = last(await say(FRIEND, "/help")).text;
    expect(help).not.toContain("/stats");
    expect(last(await say(FRIEND, "/stats")).text).toBe(last(await say(FRIEND, "/whatever")).text);
  });

  test("the admin sees what each user did, and problems with the message and the steps before it", async () => {
    const stats = last(await say(ADMIN, "/stats")).text!;
    expect(stats).toContain("📊 <b>За 7 дней</b>");
    expect(stats).toMatch(/<b>User2<\/b>: \d+ сообщ\. — записал еду \d+/);
    expect(stats).toMatch(/Кнопки и команды: .*Удалить из \/today 1/);
    expect(stats).toMatch(/• User2 · \d\d\.\d\d, \d\d:\d\d · не понял: «напиши стих»/);
    expect(stats).toMatch(/КБЖУ в правке → 🏷: «бжу 10\/22\/2»\n {3}<i>до этого: .*Изменить вес или продукты/);
    expect(stats).toMatch(/упёрся в лимит: «напиши стих»/);
    // only problems keep the text: a plain food message is not stored
    const texts = db.query("SELECT kind, text FROM events WHERE text IS NOT NULL").all() as { kind: string }[];
    expect(texts.every((e) => e.kind === "problem")).toBe(true);
  });

  test("its own call is not counted", () => {
    expect(db.query("SELECT count(*) AS n FROM events WHERE name = '/stats' AND user_id = ?").get(ADMIN)).toEqual({ n: 0 });
  });

  test("button names lose ids, days and flags", () => {
    expect(buttonName("meal:del:12")).toBe("meal:del");
    expect(buttonName("dv:12:2026-11-06")).toBe("dv");
    expect(buttonName("mi:12:0:x")).toBe("mi");
    expect(buttonName("pf:edit:goal")).toBe("pf");
  });
});
