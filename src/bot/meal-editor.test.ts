import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBot } from "./app";
import { migrate } from "./sql";
import { createStore, mealTotal, type MealItem, type Store } from "./store";
import { bunSql } from "../local/bun-sql";
import type { LlmClient } from "../core/llm";
import { recipeItem } from "./meal-items";
import { texts } from "./i18n";

let db: Database, store: Store, dir: string, bot: ReturnType<typeof createBot>, now: Date, calls: number;
let sent: { method: string; text?: string; message_id: number; reply_markup?: { inline_keyboard?: { text: string; callback_data: string }[][] } }[];
let seq = 100;
let productInfo: Record<string, unknown>, beforeModel: (() => Promise<void>) | undefined;
let expiredAck = false;
let cardId = 10;
let messageTexts: Map<number, string>;
const nutrition = { kcal: 120, protein: 20, fat: 4, carbs: 3, fiber: 0 };
const food = (label: string, grams: number): MealItem => ({ label, name_en: label, state: "unknown", food_id: null,
  food_name: null, match: "manual", grams, grams_estimated: false, per100: { ...nutrition } });
const last = () => sent.filter((x) => x.method === "sendMessage" || x.method === "editMessageText").at(-1)!;
const key = (label: string) => {
  const b = sent.flatMap((x) => x.reply_markup?.inline_keyboard?.flat() ?? []).findLast((x) => x.text === label);
  if (!b) throw new Error(`missing button ${label}: ${JSON.stringify(sent)}`);
  return b.callback_data;
};
async function tap(data: string, user = 2) {
  sent = [];
  await bot.handleUpdate({ update_id: ++seq, callback_query: { id: String(seq), from: { id: user, is_bot: false, first_name: "Test" },
    chat_instance: "test", data, message: { message_id: cardId, date: 0, chat: { id: user, type: "private" }, text: messageTexts.get(cardId) ?? "card" } } } as never);
}
async function say(text: string, reply?: number, replyText?: string) {
  sent = [];
  await bot.handleUpdate({ update_id: ++seq, message: { message_id: ++seq, date: 0, chat: { id: 2, type: "private" },
    from: { id: 2, is_bot: false, first_name: "Test" }, text,
    ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.length }] } : {}),
    ...(reply ? { reply_to_message: { message_id: reply, date: 0, chat: { id: 2, type: "private" }, from: { id: 42, is_bot: true, first_name: "Bot" }, text: replyText ?? messageTexts.get(reply) ?? "question" } } : {}),
  } } as never);
}
async function reply(text: string) {
  const pending = (await store.getUser(2))!.pending_input;
  if (pending?.kind !== "editor") throw new Error("no editor question");
  await say(text);
}
async function meal() { return store.addMeal(2, "2026-11-08", now.getTime(), "test meal", [food("Творог", 128), food("Банан", 44), food("Мёд", 10)]); }
async function recipe() {
  const ingredients = [food("Творог", 128), food("Банан", 44), food("Мёд", 10)];
  return (await store.saveProduct(2, { kind: "recipe", name: "Творог с медом", name_en: "Творог с медом", state: "as_is",
    per100: nutrition, base_per100: null, units: [{ key: "serving", grams: 182 }], recipe: ingredients, total_grams: 182, estimated: false }, now.getTime())).product;
}
async function selectFirst(mealId: number) {
  await tap(`meal:edit:${mealId}`); await tap(key("Творог · 128 г"));
}
beforeEach(async () => {
  now = new Date("2026-11-08T12:00:00Z"); calls = 0; sent = []; expiredAck = false;
  cardId = 10; messageTexts = new Map();
  beforeModel = undefined;
  productInfo = { name: null, name_en: null, basis: "per100", kcal: 120, protein: 20, fat: 5, carbs: 3,
    unit_key: null, unit_grams: null, state: null };
  dir = mkdtempSync(join(tmpdir(), "kbju-editor-"));
  copyFileSync(join(import.meta.dir, "../../data/foods.sqlite"), join(dir, "test.sqlite"));
  db = new Database(join(dir, "test.sqlite")); const sql = bunSql(db); await migrate(sql); store = createStore(sql);
  for (const id of [1, 2]) {
    await store.createUser({ id, first_name: "Test", lang: "ru", status: "approved" }, now.getTime());
    await store.updateUser(id, { profile: { sex: "male", age: 28, heightCm: 180, weightKg: 80, gymPerWeek: 4, activity: "sedentary", goal: "maintain", paceKgPerWeek: 0 } });
  }
  const llm: LlmClient = { model: "scripted", async json<T>(req: Parameters<LlmClient["json"]>[0]) {
    calls++;
    const usage = { step: req.step, promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
    if (req.schemaName === "product") { await beforeModel?.(); return { data: productInfo as T, usage }; }
    if (req.step === "parse") { await beforeModel?.(); return { data: { intent: "log", weight_kg: null, edits: [], product_name: null, total_grams: null, servings: null,
      items: [{ label: "Сыр", original: req.user, name_en: "cheddar cheese", search: ["cheddar cheese"], state: "unknown", grams: 40,
        grams_estimated: false, count: null, unit: null, dish: null }] } as T, usage }; }
    const data = JSON.parse(req.user);
    return { data: { picks: data.items.map((x: { index: number; candidates: { id: string }[] }) => ({ index: x.index, food_id: x.candidates[0]?.id,
      db_food_id: x.candidates[0]?.id, own_id: null })) } as T, usage };
  } };
  bot = createBot({ token: "test", sql, llm, adminId: 1, now: () => now, limits: { perDay: 100, perMinute: 100 },
    botInfo: { id: 42, is_bot: true, first_name: "Bot", username: "test_bot" } as never });
  bot.api.config.use(async (_prev, method, payload) => {
    const id = method === "editMessageText" ? (payload as { message_id: number }).message_id : ++seq;
    sent.push({ method, ...payload, message_id: id } as typeof sent[number]);
    if (method === "sendMessage" || method === "editMessageText") {
      cardId = id; messageTexts.set(id, (payload as { text: string }).text);
    }
    if (expiredAck && method === "answerCallbackQuery") return { ok: false, error_code: 400,
      description: "Bad Request: query is too old and response timeout expired or query ID is invalid" } as never;
    return { ok: true, result: method === "sendMessage" || method === "editMessageText"
      ? { message_id: id, date: 0, chat: { id: 2, type: "private" }, text: (payload as { text?: string }).text } : true } as never;
  });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test("all macros are visible, with a per-100-g switch that never changes totals", async () => {
  const m = await meal(); await tap(`meal:view:${m.id}:1`);
  expect(last().text).toContain("КБЖУ продуктов на 100 г");
  for (const name of ["Творог", "Банан", "Мёд"]) expect(last().text).toContain(`<b>${name}</b>`);
  expect(last().text).toContain(`Итого: ${m.total.kcal} ккал`);
  expect((await store.getMeal(m.id))!.total).toEqual(m.total);
});
test("edit selects a component; there is no free-text or replacement action", async () => {
  const m = await meal(); await selectFirst(m.id);
  expect(sent.flatMap((s) => s.reply_markup?.inline_keyboard?.flat().map((b) => b.text) ?? [])).toEqual(["КБЖУ", "Количество/Вес", "Удалить", "← Назад"]);
});
for (const lang of ["ru", "en"] as const) test(`macro and amount navigation edits the same message and Back closes input: ${lang}`, async () => {
  await store.updateUser(2, { lang });
  const t = texts(lang), m = await meal();
  await tap(`meal:edit:${m.id}`); await tap(key(`Творог · 128 ${t.g}`));
  const messageId = last().message_id;
  for (const button of [t.editor.macros, t.editor.quantity]) {
    await tap(key(button));
    const messages = sent.filter((x) => x.method === "sendMessage" || x.method === "editMessageText");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ method: "editMessageText", message_id: messageId });
    expect((await store.getUser(2))!.pending_input).toMatchObject({ kind: "editor", prompt_id: messageId });
    await tap(key(t.back));
    expect(last()).toMatchObject({ method: "editMessageText", message_id: messageId });
    expect(sent.some((x) => x.method === "sendMessage")).toBe(false);
    expect(key(t.editor.macros)).toEndWith(":macros");
    expect(key(t.editor.quantity)).toEndWith(":ask-quantity");
    expect((await store.getUser(2))!.pending_input).toBeNull();
  }
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});
test("a single product skips the list, keeps adding and deletion, and returns to the card", async () => {
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "one food", [food("Творог", 128)]);
  await tap(`meal:edit:${m.id}`);
  expect(last().text).not.toContain("Выбери продукт");
  expect(last().reply_markup!.inline_keyboard!.flat().map((b) => b.text))
    .toEqual(["КБЖУ", "Количество/Вес", "Добавить продукт", "Удалить", "← Назад"]);
  await tap(key("Добавить продукт")); await tap(key("Отмена"));
  expect(key("КБЖУ")).toEndWith(":macros");
  await tap(key("← Назад")); expect(key("Изменить")).toEndWith(":edit");
  await tap(key("Изменить")); await tap(key("Удалить"));
  expect(await store.getMeal(m.id)).toBeNull();
  await tap(key("Отменить изменение")); expect(await store.getMeal(m.id)).toEqual(m);
});
test("adding to a single-product entry restores the product list with both foods", async () => {
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "one food", [food("Творог", 128)]);
  await tap(`meal:edit:${m.id}`); await tap(key("Добавить продукт")); await reply("сыр 40 г");
  await tap(key("Изменить"));
  expect(last().text).toContain("Выбери продукт");
  expect(key("Творог · 128 г")).toEndWith(":item:0");
  expect(key("Сыр · 40 г")).toEndWith(":item:1");
  expect((await store.mealsOfDay(2, m.day))).toHaveLength(1);
  await tap(key("Сыр · 40 г")); await tap(key("Удалить")); await tap(key("Изменить"));
  expect(last().text).not.toContain("Выбери продукт"); expect(key("Добавить продукт")).toEndWith(":ask-add");
});
test("a single-ingredient saved dish retains adding, servings, and its recipe context", async () => {
  const original = await recipe();
  const p = (await store.saveProduct(2, { ...original, recipe: [food("Творог", 128)],
    units: [{ key: "serving", grams: 128 }], total_grams: 128 }, now.getTime())).product;
  await tap(`pr:open:${p.id}`); await tap(key("Изменить"));
  expect(last().text).not.toContain("Выбери продукт"); expect(last().text).toContain("состав одной порции");
  expect(key("Добавить продукт")).toEndWith(":ask-add"); expect(key("Количество порций")).toEndWith(":ask-portions");
  await tap(key("Количество порций")); await tap(key("Отмена"));
  expect(key("КБЖУ")).toEndWith(":macros");
  await tap(key("← Назад")); expect(key("Записать · 1 порц.")).toEndWith(":log");
});
test("a saved single product opens directly without offering recipe-only actions", async () => {
  const p = await perPieceProduct(); await tap(`pr:open:${p.id}`); await tap(key("Изменить"));
  const labels = last().reply_markup!.inline_keyboard!.flat().map((b) => b.text);
  expect(labels).toEqual(["КБЖУ", "Количество/Вес", "Удалить", "← Назад"]);
  await tap(key("КБЖУ")); expect(last().text).toContain("КБЖУ на 1 шт");
});
test("an explicit reply to the current edited question is accepted", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  const pending = (await store.getUser(2))!.pending_input; if (pending?.kind !== "editor") throw Error();
  await say("200", pending.prompt_id);
  expect((await store.getMeal(m.id))!.items[0].grams).toBe(200); expect(calls).toBe(0);
});
for (const lang of ["ru", "en"] as const) test(`database switching is hidden without changing saved-choice indices: ${lang}`, async () => {
  await store.updateUser(2, { lang });
  const item = { ...food("Креветки", 150), alternatives: [
    { ref: "cofid:shrimp", label: "Shrimp", per100: nutrition },
    { ref: "my:987", product_id: 987, label: "Мои креветки", per100: { ...nutrition, kcal: 90 } },
  ] };
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "shrimp", [item]);
  await tap(`meal:edit:${m.id}`);
  await tap(key(lang === "ru" ? "КБЖУ" : "Macros"));
  const mine = lang === "ru" ? "Считать по моим данным" : "Count by my data";
  const generic = lang === "ru" ? "Считать по общей базе" : "Count by the database";
  const labels = last().reply_markup?.inline_keyboard?.flat().map((b) => b.text) ?? [];
  expect(labels).not.toContain(generic); expect(labels).toContain(mine);
  expect(key(mine)).toEndWith(":source:1");
  await tap(`alt:${m.id}`);
  const options = sent.findLast((s) => s.method === "editMessageReplyMarkup")?.reply_markup?.inline_keyboard?.flat() ?? [];
  expect(options.some((b) => b.text.toLowerCase().includes(generic.toLowerCase()))).toBe(false);
  expect(options[0].callback_data).toBe(`alt:s:${m.id}:0:1`);
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});
test("product menus show nutrition once and quantity questions contain only relevant amounts", async () => {
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "shrimp", [{ ...food("Креветки", 100), match: "personal" }]);
  await tap(`meal:edit:${m.id}`);
  expect(last().text?.match(/<b>Креветки<\/b>/g)).toHaveLength(1);
  expect(last().text).not.toContain("КБЖУ продуктов на 100 г");
  await tap(key("Количество/Вес"));
  expect(last().text).toContain("<b>Креветки</b>\nСейчас: 100 г.");
  expect(last().text).toContain("Можно просто <b>150</b> — это 150 г");
  expect(last().text).not.toContain("ккал"); expect(last().text).not.toContain("по сохранённым данным");
  expect(last().text).not.toContain("Без единицы"); expect(last().text).not.toContain("не указан");
  await tap(key("Вес 1 шт"));
  expect(last().text).toContain("<b>Креветки</b> — сколько граммов весит 1 шт");
  expect(last().text).not.toContain("ккал"); expect(last().text).not.toContain("100 г"); expect(calls).toBe(0);
});
test("English quantity questions explain bare numbers with an example and omit nutrition", async () => {
  await store.updateUser(2, { lang: "en" }); const m = await meal(); await tap(`meal:edit:${m.id}`);
  await tap(key("Творог · 128 g")); await tap(key("Amount/Weight"));
  expect(last().text).toContain("Current amount: 128 g"); expect(last().text).toContain("Or just <b>150</b> for 150 g");
  expect(last().text).not.toContain("kcal"); await say("150");
  expect((await store.getMeal(m.id))!.items[0].grams).toBe(150); expect(calls).toBe(0);
});
test("weight changes one component without calling a model, and can be undone", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("200 г");
  const after = (await store.getMeal(m.id))!;
  expect(after.items.map((x) => x.grams)).toEqual([200, 44, 10]); expect(calls).toBe(0);
  expect(last().text).toContain("128 г → 200 г"); await tap(key("Отменить изменение"));
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
});
test("Edit works after applying macros even when Telegram can no longer acknowledge the click", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90 - - -"); await tap(key("Применить"));
  const edit = key("Изменить"); expiredAck = true; await tap(edit);
  expect(last().text).toContain("Выбери продукт"); expect(key("Творог · 128 г")).toContain(":item:0");
  await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await say("200 г");
  const after = (await store.getMeal(m.id))!;
  expect(after.items.map((x) => x.grams)).toEqual([200,44,10]); expect(after.items[0].per100.kcal).toBe(90); expect(calls).toBe(0);
});
test("invalid numbers and a second product never become a weight or a new meal", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  for (const text of ["-200", "0", "Infinity", "10001", "банан 200 г"]) { await reply(text); expect(last().text).toContain("Нужен вес"); }
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
  await reply("0,2 кг"); expect((await store.getMeal(m.id))!.items[0].grams).toBe(200);
});
test("ordinary messages are accepted without a forced reply; old explicit replies do not log food", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  const pending = (await store.getUser(2))!.pending_input;
  if (pending?.kind !== "editor") throw Error();
  await say("200"); expect((await store.getMeal(m.id))!.items[0].grams).toBe(200);
  await say("250", pending.prompt_id);
  expect(last().text).toContain("вопрос уже закрыт"); expect((await store.getMeal(m.id))!.items[0].grams).toBe(200); expect(calls).toBe(0);
});
test("an unchanged question still accepts an answer hours later, and a command cancels it", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  now = new Date(now.getTime() + 12 * 3600000); await reply("200");
  expect((await store.getMeal(m.id))!.items.map((x) => x.grams)).toEqual([200,44,10]);
  await tap(`meal:edit:${m.id}`); await tap(key("Творог · 200 г"));
  await tap(key("Количество/Вес")); await say("/products"); expect((await store.getUser(2))!.pending_input).toBeNull();
});
test("stale buttons cannot delete a shifted component, and another user cannot open the session", async () => {
  const m = await meal(); await selectFirst(m.id); const old = key("Удалить");
  await tap(old, 1); expect((await store.getMeal(m.id))!.items).toHaveLength(3);
  await tap(old); expect((await store.getMeal(m.id))!.items.map((x) => x.label)).toEqual(["Банан", "Мёд"]);
  await tap(old); expect(last().text).toContain("Выбери продукт"); expect((await store.getMeal(m.id))!.items).toHaveLength(2);
});
test("a competing session refreshes the composition instead of replaying an old deletion", async () => {
  const m = await meal(); await selectFirst(m.id); const staleDelete = key("Удалить");
  await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("200"); await tap(staleDelete);
  expect(last().text).toContain("Выбери продукт"); expect(key("Творог · 200 г")).toContain(":item:0");
  expect((await store.getMeal(m.id))!.items).toHaveLength(3);
});
test("deleting the whole meal is reversible with its original id, day and timestamp", async () => {
  const m = await meal(); await tap(`meal:del:${m.id}`); expect(await store.getMeal(m.id)).toBeNull();
  await tap(key("Отменить изменение")); expect(await store.getMeal(m.id)).toEqual(m);
});
test("adding food changes the selected entry, not a second copy", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Добавить продукт")); await reply("сыр 40 г");
  expect((await store.getMeal(m.id))!.items).toHaveLength(4);
  expect((await store.mealsOfDay(2, m.day))).toHaveLength(1); expect(calls).toBe(2);
});
test("an editor model failure records its operation and input without exposing provider errors", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Добавить продукт"));
  beforeModel = async () => { throw new Error("Synthetic provider failure: secret-test-credential"); };
  const logs = spyOn(console, "error").mockImplementation(() => {});
  try {
    await reply("сыр 40 г");
    const problems = (await store.eventsSince(0)).filter((e) => e.kind === "problem");
    expect(problems).toHaveLength(1);
    expect(problems[0].name).toBe("editor_error");
    expect(JSON.parse(problems[0].text!)).toEqual({ operation: "input:add", errorType: "Error", input: "сыр 40 г" });
    expect(last().text).toContain("Не получилось разобрать");
    expect(JSON.stringify([logs.mock.calls, problems, sent])).not.toContain("secret-test-credential");
    expect((await store.getMeal(m.id))!.items).toEqual(m.items);
    expect((await store.getUser(2))!.pending_input?.kind).toBe("editor");
  } finally { logs.mockRestore(); }
});
test("a failed editor save records its callback in the admin history", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  await reply("90 20 1 0"); await tap(key("Применить"));
  db.exec("CREATE TRIGGER fail_product_save BEFORE INSERT ON products BEGIN SELECT RAISE(FAIL, 'Synthetic storage failure'); END;");
  const save = key(texts("ru").btnRemember);
  const logs = spyOn(console, "error").mockImplementation(() => {});
  try {
    await tap(save);
    const problems = (await store.eventsSince(0)).filter((e) => e.kind === "problem");
    expect(problems).toHaveLength(1);
    expect(problems[0].name).toBe("editor_error");
    expect(JSON.parse(problems[0].text!)).toMatchObject({ operation: "callback:remember", input: save });
    expect(last().text).toContain("Synthetic storage failure");
    expect(JSON.stringify([logs.mock.calls, problems])).not.toContain("Synthetic storage failure");
    expect(await store.products(2)).toHaveLength(0);
  } finally { logs.mockRestore(); }
});
test("invalid editor input is not recorded as a technical failure", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("0");
  expect(last().text).toContain("Нужен вес");
  expect(last().text).toContain("«← Назад»");
  expect((await store.eventsSince(0)).filter((e) => e.kind === "problem")).toHaveLength(0);
});
test("label values modify one component, and saving them is explicit", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  await reply("в 100 г: 120 ккал Б 20 Ж 5 У 3");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100.fat).toBe(5);
  expect((await store.getMeal(m.id))!.items.slice(1)).toEqual(m.items.slice(1));
  expect(await store.products(2)).toHaveLength(0); await tap(key("✅ Да, всегда считать так")); expect(await store.products(2)).toHaveLength(1);
});
test("a saved dish opens without a meal time, logs its selected number of servings once", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`);
  expect(last().text).toContain("Сохранённое блюдо"); expect(last().text).not.toContain("Завтрак"); expect(last().text).not.toMatch(/\d\d:\d\d/);
  expect(last().text).toContain("<b>Банан</b>"); await tap(key("Количество порций")); await reply("0,5");
  const log = key("Записать · 0,5 порц."); await tap(log); await tap(log);
  const meals = await store.mealsOfDay(2, "2026-11-08"); expect(meals).toHaveLength(1); expect(meals[0].items[0].grams).toBe(91);
  expect(meals[0].items[0].components![0].grams).toBe(64);
});
test("ingredient weight in a logged dish keeps the other ingredients and the template", async () => {
  const p = await recipe(); const m = await store.addMeal(2, "2026-11-08", now.getTime(), p.name, [recipeItem(p)]);
  await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("200");
  const after = (await store.getMeal(m.id))!;
  expect(after.items[0].components!.map((x) => x.grams)).toEqual([200, 44, 10]);
  expect((await store.getProduct(p.id))!.recipe![0].grams).toBe(128);
  expect(last().text).toContain("Сохранённый рецепт прежний");
  await tap(key("Обновить сохранённое блюдо")); await tap(key("Обновить рецепт"));
  expect((await store.getProduct(p.id))!.recipe![0].grams).toBe(200);
});
test("changing a library recipe updates future portions and leaves older snapshots intact", async () => {
  const p = await recipe(); const old = await store.addMeal(2, "2026-11-07", now.getTime() - 86400000, p.name, [recipeItem(p)]);
  await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await reply("200");
  expect((await store.getProduct(p.id))!.recipe![0].grams).toBe(200);
  expect((await store.getMeal(old.id))!.items[0].components![0].grams).toBe(128);
  const updated = (await store.getProduct(p.id))!; const next = await store.addMeal(2, "2026-11-08", now.getTime(), updated.name, [recipeItem(updated)]);
  expect(next.items[0].components![0].grams).toBe(200);
});
test("legacy recipe entries get a snapshot before the library template changes", async () => {
  const p = await recipe(); const item = recipeItem(p); delete item.components; delete item.recipe_serving_grams;
  const t = mealTotal([item]);
  db.run("INSERT INTO meals (user_id,day,created_at,text,items,kcal,protein,fat,carbs,fiber) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [2,"2026-11-07",now.getTime(),p.name,JSON.stringify([item]),t.kcal,t.protein,t.fat,t.carbs,t.fiber]);
  const id = Number((db.query("SELECT max(id) id FROM meals").get() as { id: number }).id);
  await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await reply("200");
  expect((await store.getMeal(id))!.items[0].components![0].grams).toBe(128);
  expect((await store.getMeal(id))!.total).toEqual(t);
});
test("old generic-source buttons cannot turn an entire saved dish into cottage cheese", async () => {
  const p = await recipe(); const item = recipeItem(p);
  item.alternatives = [{ ref: "cofid:any", label: "Cheese, cottage", per100: nutrition }];
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), p.name, [item]);
  await tap(`alt:s:${m.id}:0:0`); expect((await store.getMeal(m.id))!.items).toEqual(m.items);
});
test("changing servings after changing an ingredient scales the new composition", async () => {
  const p = await recipe(); const m = await store.addMeal(2, "2026-11-08", now.getTime(), p.name, [recipeItem(p)]);
  await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("200");
  await tap(key("Изменить")); await tap(key("Количество порций")); await reply("2");
  const parent = (await store.getMeal(m.id))!.items[0]; expect(parent.components!.map((x) => x.grams)).toEqual([400, 88, 20]); expect(parent.count).toBe(2);
});
test("the edit view from today keeps the way back to the same day", async () => {
  const m = await meal(); await tap(`dv:e:${m.id}:${m.day}`); await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await reply("200");
  expect(key("← К дню")).toBe(`dv:day:${m.day}`);
});
test("English users see English editing controls and validation", async () => {
  await store.updateUser(2, { lang: "en" }); const m = await meal(); await tap(`meal:edit:${m.id}`);
  await tap(key("Творог · 128 g")); await tap(key("Amount/Weight")); await reply("banana 200 g"); expect(last().text).toContain("Enter a weight");
  expect(last().text).toContain("← Back");
});

test("a saved dish card shows its total without opening any ingredients", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`);
  expect(last().text).toContain(`Итого: ${mealTotal([recipeItem(p)]).kcal} ккал`);
});
test("deleting a recipe preserves old ingredient snapshots and can be undone", async () => {
  const p = await recipe(); const item = recipeItem(p); delete item.components;
  const t = mealTotal([item]);
  db.run("INSERT INTO meals (user_id,day,created_at,text,items,kcal,protein,fat,carbs,fiber) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [2,"2026-11-07",now.getTime(),p.name,JSON.stringify([item]),t.kcal,t.protein,t.fat,t.carbs,t.fiber]);
  const id = (db.query("SELECT max(id) id FROM meals").get() as { id: number }).id;
  await tap(`pr:open:${p.id}`); await tap(key("Удалить")); expect(await store.getProduct(p.id)).toBeNull();
  expect((await store.getMeal(id))!.items[0].components).toHaveLength(3);
  await tap(key("Отменить изменение")); expect(await store.getProduct(p.id)).toEqual(p);
});
test("old edit and macros buttons on a saved dish now select its ingredients", async () => {
  const p = await recipe(); const m = await store.addMeal(2, "2026-11-08", now.getTime(), p.name, [recipeItem(p)]);
  for (const old of [`meal:fix:${m.id}`, `mi:${m.id}:0`]) {
    await tap(old); expect(key("Творог · 128 г")).toContain(":item:0.0"); expect((await store.getUser(2))!.pending_input).toBeNull();
  }
});
test("removing an ingredient from a library recipe can be undone", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Творог · 128 г")); await tap(key("Удалить"));
  expect((await store.getProduct(p.id))!.recipe).toHaveLength(2); await tap(key("Отменить изменение"));
  expect((await store.getProduct(p.id))!.recipe).toHaveLength(3);
});
test("an invalid label answer keeps the question open and never deletes the meal", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  // Invalid values never reach the model or change a stored entry.
  await reply("не знаю"); expect(last().text).toContain("Введи от 1 до 4 чисел по порядку");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect((await store.getUser(2))!.pending_input?.kind).toBe("editor");
});

test("an addition finishing after cancellation cannot change the entry", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Добавить продукт")); const cancel = key("Отмена");
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  beforeModel = async () => { started(); await gate; };
  const response = reply("сыр 40 г");
  await entered; await tap(cancel); finish(); await response;
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  expect((await store.getUser(2))!.pending_input).toBeNull(); expect(last().text).toContain("вопрос уже закрыт");
});

test("a command during an addition abandons the change", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Добавить продукт"));
  let started!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  beforeModel = async () => { started(); await gate; };
  const response = reply("сыр 40 г");
  await entered; await say("/products"); finish(); await response;
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  expect((await store.getUser(2))!.pending_input).toBeNull();
});

async function perPieceProduct() {
  return (await store.saveProduct(2, { kind: "food", name: "Батончик", name_en: "bar", state: "as_is", per100: nutrition,
    base_per100: null, units: [{ key: "piece", grams: null }], recipe: null, total_grams: null, estimated: false }, now.getTime())).product;
}
test("a per-piece saved product never claims to have a known gram weight", async () => {
  const p = await perPieceProduct(); await tap(`pr:open:${p.id}`); expect(last().text).toContain("1 шт"); expect(last().text).not.toContain("100 г");
  await tap(key("КБЖУ на 100 г")); expect(last().text).toContain("Вес штуки неизвестен");
});
test("editing a saved product keeps new unit weights, does not ask to save again, and undo restores the units", async () => {
  const p = await perPieceProduct(); await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Количество/Вес"));
  await reply("50");
  const after = (await store.getProduct(p.id))!; expect(after.units).toEqual([{ key: "piece", grams: 50 }]);
  expect(after.per100!.kcal).toBe(240); expect(last().text).not.toContain("Сохранить это");
  await tap(key("Отменить изменение")); expect(await store.getProduct(p.id)).toEqual(p);
});
test("per-100-g values for a per-piece product require a real unit weight", async () => {
  const p = await perPieceProduct(); await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("КБЖУ"));
  await tap(key("КБЖУ на 100 г")); await reply("120 20 5 3"); expect(last().text).toContain("сколько граммов весит"); expect(await store.getProduct(p.id)).toEqual(p);
});
test("a gram weight on a food previously counted only by pieces preserves its known nutrition", async () => {
  const p = await perPieceProduct(); const m = await store.addMeal(2, "2026-11-08", now.getTime(), "bar", [{ ...food(p.name, 200), count: 2, unit: "piece", unit_grams_known: false }]);
  await tap(`meal:edit:${m.id}`); await tap(key("Количество/Вес")); await reply("100 г"); await reply("50");
  expect((await store.getMeal(m.id))!.total).toEqual(m.total); expect((await store.getMeal(m.id))!.items[0].unit_grams_known).toBe(true);
});
test("a library recipe cannot lose its final ingredient accidentally", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`);
  for (const name of ["Творог · 128 г", "Банан · 44 г"]) {
    await tap(key("Изменить")); await tap(key(name)); await tap(key("Удалить"));
  }
  await tap(key("Изменить")); await tap(key("Удалить"));
  expect(last().text).toContain("хотя бы один продукт"); expect((await store.getProduct(p.id))!.recipe).toHaveLength(1);
});
test("edited meal cards still offer saving a new dish", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await reply("200");
  expect(key("💾 Сохранить как блюдо")).toBe(`rc:${m.id}`);
});

test("saved data changes only the selected food; a legacy reverse callback preserves unit weights", async () => {
  const initial = { ...food("Хлеб", 80), count: 2, unit: "slice" as const, unit_grams_known: true,
    alternatives: [{ ref: "my:987", product_id: 987, label: "Мой хлеб", per100: { ...nutrition, kcal: 200 }, units: [{ key: "slice" as const, grams: 25 }] }] };
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "bread and banana", [initial, food("Банан", 100)]);
  await tap(`meal:edit:${m.id}`); await tap(key("Хлеб · 2 ломт. · 80 г")); await tap(key("КБЖУ")); await tap(key("Считать по моим данным"));
  expect((await store.getMeal(m.id))!.items[0].grams).toBe(50);
  expect((await store.getMeal(m.id))!.items[1]).toEqual(m.items[1]);
  await tap(key("Изменить")); await tap(key("Мой хлеб · 2 ломт. · 50 г")); await tap(key("КБЖУ"));
  expect(last().reply_markup?.inline_keyboard?.flat().map((b) => b.text)).not.toContain("Считать по общей базе");
  await tap(key("← Назад").replace(/:cancel$/, ":source:0"));
  expect((await store.getMeal(m.id))!.items[0].grams).toBe(80);
});

test("nested saved dishes are frozen before the containing recipe changes", async () => {
  const inner = await recipe(); const reference = recipeItem(inner); delete reference.components;
  const outer = (await store.saveProduct(2, { ...inner, name: "Большое блюдо", name_en: "big dish", recipe: [reference] }, now.getTime())).product;
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), outer.name, [recipeItem(outer)]);
  expect(m.items[0].components![0].components).toHaveLength(3);
  await store.saveProduct(2, { ...inner, recipe: [food("Творог", 182)] }, now.getTime());
  expect((await store.getMeal(m.id))!.items[0].components![0].components).toHaveLength(3);
});

test("large dish cards keep every ingredient and respect the Telegram message limit, including logging and today", async () => {
  const original = await recipe();
  const ingredients = Array.from({ length: 65 }, (_, i) => food(`Ингредиент ${i + 1}`, 100));
  const p = (await store.saveProduct(2, { ...original, recipe: ingredients, total_grams: 6500, units: [{ key: "serving", grams: 6500 }] }, now.getTime())).product;
  await tap(`pr:open:${p.id}`);
  let messages = sent.filter((x) => x.text); expect(messages.length).toBeGreaterThan(1);
  expect(messages.every((x) => x.text!.length <= 4096)).toBe(true);
  expect(messages.map((x) => x.text).join("\n")).toContain("Ингредиент 65");
  await tap(key("Записать · 1 порц."));
  messages = sent.filter((x) => x.text); expect(messages.every((x) => x.text!.length <= 4096)).toBe(true);
  const [m] = await store.mealsOfDay(2, "2026-11-08"); await tap(`dv:${m.id}:${m.day}`);
  messages = sent.filter((x) => x.text); expect(messages.length).toBeGreaterThan(1);
  expect(messages.every((x) => x.text!.length <= 4096)).toBe(true);
  expect(messages.map((x) => x.text).join("\n")).toContain("Ингредиент 65");
});

test("editing a library dish always shows one serving even after selecting two to log", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`); await tap(key("Количество порций")); await reply("2");
  expect(last().text).toContain("256 г"); await tap(key("Изменить"));
  expect(last().text).toContain("состав одной порции"); expect(last().text).toContain("128 г"); expect(last().text).not.toContain("256 г");
});

test("ingredient and action buttons still work days later when their context is unchanged", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); const select = key("Творог · 128 г");
  now = new Date(now.getTime() + 14 * 86400000); await tap(select);
  expect(key("Количество/Вес")).toContain(":ask-quantity"); const weight = key("Количество/Вес");
  now = new Date(now.getTime() + 14 * 86400000); await tap(weight); await reply("200");
  expect((await store.getMeal(m.id))!.items.map((x) => x.grams)).toEqual([200,44,10]); expect(calls).toBe(0);
});

test("an older ingredient button opens the current composition instead of the food shifted into its position", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); const select = key("Творог · 128 г");
  await tap(select); const oldWeight = key("Количество/Вес"); await tap(key("Удалить"));
  for (const button of [select, oldWeight]) {
    await tap(button); expect(last().text).toContain("Выбери продукт");
    expect(key("Банан · 44 г")).toContain(":item:0"); expect((await store.getUser(2))!.pending_input).toBeNull();
  }
  expect((await store.getMeal(m.id))!.items.map((x) => x.grams)).toEqual([44,10]);
});

test("an old edit button after a completed input refreshes and can immediately start another edit", async () => {
  const m = await meal(); await tap(`meal:edit:${m.id}`); const back = key("← Назад");
  await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await reply("200"); const edit = key("Изменить");
  await tap(edit); await tap(key("Банан · 44 г")); await tap(key("Количество/Вес")); await reply("50");
  await tap(edit); expect(last().text).toContain("Выбери продукт");
  await tap(key("Творог · 200 г")); await tap(key("Количество/Вес")); await reply("210");
  expect((await store.getMeal(m.id))!.items.map((x) => x.grams)).toEqual([210,50,10]);
  await tap(back); expect(last().text).toContain("Итого");
});

test("a deleted meal cannot be changed through another old editor session", async () => {
  const m = await meal(); await selectFirst(m.id); const oldWeight = key("Количество/Вес");
  await tap(`meal:del:${m.id}`); await tap(oldWeight);
  expect(last().text).toBe("Эта запись уже удалена"); expect(await store.getMeal(m.id)).toBeNull();
  await tap(`meal:edit:${m.id}`); expect(last().text).toBe("Эта запись уже удалена");
});

test("a changed library recipe refreshes an old card without restoring the obsolete recipe", async () => {
  const p = await recipe(); await tap(`pr:open:${p.id}`); const edit = key("Изменить");
  await store.saveProduct(2, { ...p, recipe: [food("Сыр", 100)], units: [{ key: "serving", grams: 100 }], total_grams: 100 }, now.getTime());
  await tap(edit); expect(last().text).toContain("<b>Сыр</b>"); expect(key("Количество/Вес")).toContain(":ask-quantity");
  expect(last().text).not.toContain("устарела"); expect((await store.getProduct(p.id))!.recipe).toHaveLength(1);
});

test("an answer after an external composition change refreshes instead of applying it to another ingredient", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  await store.updateMealItems(m.id, m.items.slice(1)); await reply("200");
  expect(last().text).toContain("Выбери продукт"); expect((await store.getMeal(m.id))!.items.map((x) => x.grams)).toEqual([44,10]);
  expect((await store.getUser(2))!.pending_input).toBeNull();
});

test("the product menu puts macros on the left and amount on the right, with no forced reply", async () => {
  const m = await meal(); await selectFirst(m.id);
  expect(last().reply_markup?.inline_keyboard?.[0].map((x) => x.text)).toEqual(["КБЖУ", "Количество/Вес"]);
  await tap(key("КБЖУ")); expect(JSON.stringify(sent)).not.toContain("force_reply");
  await say("90 ккал Б 20"); expect(last().text).toContain("Без изменений: жиры, углеводы");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
  await tap(key("Применить")); const changed = (await store.getMeal(m.id))!.items[0];
  expect(changed.per100).toEqual({ ...nutrition, kcal: 90 }); expect(calls).toBe(0);
});

test("calories-only edits leave every macro as it was and can be revised or cancelled", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90 ккал");
  expect(last().text).toContain("Без изменений: белки, жиры, углеводы");
  await tap(key("Ввести заново")); await say("100 ккал"); await tap(key("Отмена"));
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await tap(key("КБЖУ")); await say("100 ккал"); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 100 }); expect(calls).toBe(0);
});

for (const preview of [false, true]) test(`all skipped values keep the meal unchanged, including a pending preview: ${preview}`, async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  if (preview) await say("90 21 2 0");
  await say("- - - -");
  expect(last().text).toContain("Все значения оставлены прежними");
  expect(last().reply_markup?.inline_keyboard?.flat().map((x) => x.text)).toEqual(["КБЖУ", "Количество/Вес", "Удалить", "← Назад"]);
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  expect((await store.getUser(2))!.pending_input).toBeNull();
  expect(await store.products(2)).toHaveLength(0); expect(calls).toBe(0);
});

test("all skipped values never ask for a unit weight or change a saved product", async () => {
  const p = await perPieceProduct(); await tap(`pr:open:${p.id}`); await tap(key("Изменить"));
  await tap(key("КБЖУ")); await tap(key("КБЖУ на 100 г"));
  await say("- - - -");
  expect(last().text).toContain("Все значения оставлены прежними");
  expect(last().text).not.toContain("сколько граммов весит"); expect(await store.getProduct(p.id)).toEqual(p); expect(calls).toBe(0);
});

test("a preview keeps macro input open and accepts a replacement without replying or saving", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  await say("90 21 2 0"); const obsoleteApply = key("Применить");
  const pending = (await store.getUser(2))!.pending_input;
  expect(pending?.kind).toBe("editor"); expect(last().text).toContain("Изменения ещё не сохранены");
  expect(key("Ввести заново")).toContain(":revise-macros");
  expect(JSON.stringify(sent)).not.toContain("force_reply");
  await say("100 - - -");
  expect(last().text).toContain("Без изменений: белки, жиры, углеводы");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 100 });
  await tap(obsoleteApply);
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 100 }); expect(calls).toBe(0);
});

test("an explicit reply to the preview can revise values, while a reply to an older question cannot", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  const question = last().message_id; await say("90"); const preview = last().message_id;
  await say("100", question); expect(last().text).toContain("вопрос уже закрыт");
  await say("100 - - -", preview); expect(last().text).toContain("Без изменений: белки, жиры, углеводы");
  await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 100 }); expect(calls).toBe(0);
});

for (const replyToError of [false, true]) test(`replies to an active question and its error belong to the same input: ${replyToError}`, async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); const question = last().message_id;
  await say("90 20 1 0 5"); const error = last().message_id;
  await say("90 - - -", replyToError ? error : question);
  expect(last().text).toContain("Без изменений: белки, жиры, углеводы"); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 90 });
  await say("100 - - -", error); expect(last().text).toContain("вопрос уже закрыт");
  expect((await store.getMeal(m.id))!.items[0].per100.kcal).toBe(90); expect(calls).toBe(0);
});

for (const reenter of [false, true]) test(`an earlier Apply never closes a newer macro input: ${reenter}`, async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90"); const oldApply = key("Применить");
  if (reenter) await tap(key("Ввести заново"));
  else await say("100");
  const pending = (await store.getUser(2))!.pending_input;
  await tap(oldApply); expect(last().text).toContain("Новый ввод остаётся открыт");
  expect((await store.getUser(2))!.pending_input).toMatchObject({ kind: "editor", revision: (pending as { revision: number }).revision });
  await say("110 - - -"); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 110 }); expect(calls).toBe(0);
});

test("orphan macro values explain how to open input instead of falling through to food recognition", async () => {
  const m = await meal(); await selectFirst(m.id);
  for (const text of ["- - - -", "90 - - -"]) {
    await say(text); expect(last().text).toContain("Сейчас ввод КБЖУ не открыт");
    expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
  }
  await selectFirst(m.id); await tap(key("КБЖУ")); await say("90"); await tap(key("Отмена")); await say("90 - - -");
  expect(last().text).toContain("Сейчас ввод КБЖУ не открыт");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});

test("leaving a preview closes macro input and still permits logging food normally", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90");
  await say("/products"); expect((await store.getUser(2))!.pending_input).toBeNull();
  await say("сыр 40 г"); expect(await store.mealsOfDay(2, m.day)).toHaveLength(2);
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(2);
});

test("invalid macro values explain the actual error and keep the question or preview open", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  for (const preview of [false, true]) {
    if (preview) await say("90");
    for (const [text, explanation] of [
      ["90 20 1 0 5", "больше четырёх"], ["90 -20", "не могут быть отрицательными"],
      ["Б 20 Б 21", "указано дважды"], ["90 101", "Проверь «белки»: допустимо от 0 до 100"],
      ["1шт = 30г, кбжу 90 20 1 0", "Количество и вес штуки меняются отдельно"],
      ["не знаю", "Введи от 1 до 4 чисел по порядку"],
    ]) {
      await say(text); expect(last().text).toContain(explanation);
      expect((await store.getUser(2))!.pending_input?.kind).toBe("editor");
      expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
    }
  }
  await say("90 - - -"); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.items[0].per100).toEqual({ ...nutrition, kcal: 90 });
});

test("skip syntax in amount input reports an amount error and keeps that mode open", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await say("- - - -");
  const error = last().message_id;
  expect(last().text).toContain("Нужен вес"); expect((await store.getUser(2))!.pending_input?.kind).toBe("editor");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); await say("200", error);
  expect((await store.getMeal(m.id))!.items[0].grams).toBe(200); expect(calls).toBe(0);
});

for (const { text, patch, retained } of [
  { text: "90", patch: { kcal: 90 }, retained: "белки, жиры, углеводы" },
  { text: "90 21", patch: { kcal: 90, protein: 21 }, retained: "жиры, углеводы" },
  { text: "90 21 2", patch: { kcal: 90, protein: 21, fat: 2 }, retained: "углеводы" },
  { text: "90 - 2 0", patch: { kcal: 90, fat: 2, carbs: 0 }, retained: "белки" },
  { text: "- 21", patch: { protein: 21 }, retained: "калории, жиры, углеводы" },
]) test(`positional macro edit previews and preserves omitted fields: ${text}`, async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ"));
  expect(key("✓ КБЖУ на 100 г")).toContain(":basis-grams");
  expect(last().text).toContain("КБЖУ на 100 г"); expect(last().text).not.toContain("КБЖУ КБЖУ");
  expect(last().text).toContain("поставь минус: <b>90 - 1 0</b>");
  await say(text);
  expect(last().text).toContain(`Без изменений: ${retained}`);
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await tap(key("Применить"));
  const after = (await store.getMeal(m.id))!;
  expect(after.items[0].per100).toEqual({ ...nutrition, ...patch });
  expect(after.items[0].grams).toBe(m.items[0].grams);
  expect(after.items.slice(1)).toEqual(m.items.slice(1)); expect(calls).toBe(0);
});

test("macro view buttons name their basis and switch without changing the meal", async () => {
  const m = await meal(); await tap(`meal:view:${m.id}:0`);
  await tap(key("КБЖУ на 100 г"));
  expect(last().text).toContain("КБЖУ продуктов на 100 г");
  await tap(key("КБЖУ на порцию"));
  expect(key("КБЖУ на 100 г")).toContain(":view");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});

test("the reported mixed shrimp answer is rejected, and per-100-g values produce the expected total", async () => {
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "shrimp and rice", [food("Креветки", 150), food("Рис", 100)]);
  await tap(`meal:edit:${m.id}`); await tap(key("Креветки · 150 г")); await tap(key("КБЖУ"));
  await say("1шт = 30г, кбжу 90 20 1 0"); expect(last().text).toContain("Количество и вес штуки меняются отдельно");
  expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await say("90 20 1 0"); expect(last().text).toContain("135 ккал · Б 30"); await tap(key("Применить"));
  const after = (await store.getMeal(m.id))!; expect(after.items[0].per100.kcal).toBe(90); expect(after.items[0].grams).toBe(150);
  expect(after.items[1]).toEqual(m.items[1]); expect(calls).toBe(0);
});

test("pieces request a unit weight and keep the per-100-g nutrition basis", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await say("5 шт.");
  expect(last().text).toContain("сколько граммов весит 1 шт"); expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await say("30"); const changed = (await store.getMeal(m.id))!.items[0];
  expect(changed.count).toBe(5); expect(changed.grams).toBe(150); expect(changed.per100).toEqual(nutrition); expect(changed.per_unit).toBeNull();
  await tap(key("Отменить изменение")); expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});

test("cancelling the unit-weight question never applies a partially entered quantity", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес")); await say("5 шт."); await tap(key("← Назад"));
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect((await store.getUser(2))!.pending_input).toBeNull();
});

test("per-piece macros require an explicit basis, wait for a weight, and apply only after confirmation", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await tap(key("КБЖУ на 1 шт")); await say("90 20 1 0");
  expect(last().text).toContain("сколько граммов весит"); await say("32");
  expect(last().text).toContain("360 ккал · Б 80"); expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await tap(key("Применить")); let changed = (await store.getMeal(m.id))!.items[0];
  expect(changed.grams).toBe(128); expect(changed.per_unit?.values.kcal).toBe(90);
  await tap(key("Изменить")); await tap(key("Творог · 128 г")); await tap(key("Количество/Вес")); await tap(key("Вес 1 шт")); await say("64");
  changed = (await store.getMeal(m.id))!.items[0]; expect(changed.grams).toBe(128); expect(changed.per_unit?.values.kcal).toBe(90); expect(changed.per100.kcal).toBeCloseTo(140.625);
});

test("a saved per-piece label and unit weight survive reopening and future logging, while old entries stay frozen", async () => {
  const p = await perPieceProduct(); const old = await store.addMeal(2, "2026-11-07", now.getTime(), "bar", [{ ...food(p.name, 100), product_id: p.id, match: "personal", count: 1, unit: "piece", unit_grams_known: false }]);
  await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Количество/Вес")); await say("30");
  const saved = (await store.getProduct(p.id))!; expect(saved.per_unit?.values.kcal).toBe(120); expect(saved.per100!.kcal).toBeCloseTo(400);
  expect((await store.getMeal(old.id))!.items[0].unit_grams_known).toBe(false);
  await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("КБЖУ"));
  expect(last().text).toContain("КБЖУ на 1 шт"); await say("90 ккал"); await tap(key("Применить"));
  const updated = (await store.getProduct(p.id))!; expect(updated.per100!.kcal).toBe(300);
  const logged = await store.addMeal(2, "2026-11-08", now.getTime(), "2 bars", [{ ...food(p.name, 60), per100: updated.per100!, product_id: p.id, match: "personal", count: 2, unit: "piece", unit_grams_known: true }]);
  expect(logged.total.kcal).toBe(180); expect(logged.items[0].per_unit?.values.kcal).toBe(90);
  expect((await store.getMeal(old.id))!.total).toEqual(old.total); expect(calls).toBe(0);
});

test("old explicit replies cannot answer a new question, and navigation leaves the input mode", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("Количество/Вес"));
  const pending = (await store.getUser(2))!.pending_input; if(pending?.kind!=="editor") throw Error();
  await tap(key("← Назад")); await tap(key("КБЖУ")); await say("200", pending.prompt_id, pending.prompt_text);
  expect(last().text).toContain("вопрос уже закрыт"); expect((await store.getMeal(m.id))!.items).toEqual(m.items);
  await tap(`dv:day:${m.day}`); expect((await store.getUser(2))!.pending_input).toBeNull();
});

test("a stale apply button refreshes after another edit and cannot overwrite it", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90 ккал"); const apply = key("Применить");
  await store.updateMealItems(m.id, [{ ...m.items[0], grams: 200 }, ...m.items.slice(1)]); await tap(apply);
  expect(last().text).toContain("Выбери продукт"); const current = (await store.getMeal(m.id))!.items[0];
  expect(current.grams).toBe(200); expect(current.per100.kcal).toBe(120);
});

test("per-unit nutrition on counted food needs no gram weight until grams are explicitly requested", async () => {
  const p = await perPieceProduct(); const m = await store.addMeal(2, "2026-11-08", now.getTime(), "2 bars", [{ ...food(p.name, 200), product_id: p.id, match: "personal", count: 2, unit: "piece", unit_grams_known: false }]);
  await tap(`meal:edit:${m.id}`); await tap(key("КБЖУ")); await say("90 ккал");
  expect(last().text).toContain("180 ккал"); await tap(key("Применить"));
  expect((await store.getMeal(m.id))!.total.kcal).toBe(180);
  await tap(key("Изменить")); await tap(key("Количество/Вес")); await say("3 шт");
  expect((await store.getMeal(m.id))!.total.kcal).toBe(270); expect((await store.getMeal(m.id))!.items[0].unit_grams_known).toBe(false); expect(calls).toBe(0);
});

test("a legacy database-source callback still requests an unknown piece weight", async () => {
  const p = await perPieceProduct(); const item = { ...food(p.name, 200), product_id: p.id, match: "personal" as const, count: 2, unit: "piece" as const, unit_grams_known: false,
    alternatives: [{ ref: "cofid:test", label: "Generic bar", per100: { ...nutrition, kcal: 400 } }] };
  const m = await store.addMeal(2, "2026-11-08", now.getTime(), "2 bars", [item]);
  await tap(`meal:edit:${m.id}`); await tap(key("КБЖУ"));
  await tap(key("← Назад").replace(/:cancel$/, ":source:0"));
  expect((await store.getMeal(m.id))!.total.kcal).toBe(240); expect(last().text).toContain("сколько граммов весит");
  await say("30"); const changed = (await store.getMeal(m.id))!;
  expect(changed.total.kcal).toBe(240); expect(changed.items[0].grams).toBe(60); expect(changed.items[0].per100.kcal).toBe(400); expect(changed.items[0].per_unit).toBeNull();
});

test("remembering label values preserves the undo for the actual entry edit", async () => {
  const m = await meal(); await selectFirst(m.id); await tap(key("КБЖУ")); await say("90 ккал"); await tap(key("Применить"));
  await tap(key("✅ Да, всегда считать так")); await tap(key("Отменить изменение"));
  expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect((await store.products(2))[0].per100!.kcal).toBe(90);
});

test("the same deterministic edit flow works for saved recipe ingredients without rewriting old meals", async () => {
  const p = await recipe(); const old = await store.addMeal(2, "2026-11-07", now.getTime(), p.name, [recipeItem(p)]);
  await tap(`pr:open:${p.id}`); await tap(key("Изменить")); await tap(key("Творог · 128 г")); await tap(key("КБЖУ")); await say("90 ккал");
  expect((await store.getProduct(p.id))!.recipe![0].per100.kcal).toBe(120); await tap(key("Применить"));
  expect((await store.getProduct(p.id))!.recipe![0].per100).toEqual({ ...nutrition, kcal: 90 });
  expect((await store.getMeal(old.id))!.items[0].components![0].per100).toEqual(nutrition); expect(calls).toBe(0);
});

test("English users can enter partial macros and see the confirmation in English", async () => {
  await store.updateUser(2, { lang: "en" }); const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Творог · 128 g")); await tap(key("Macros"));
  expect(key("✓ Macros per 100 g")).toContain(":basis-grams");
  expect(key("Macros per 1 pc")).toContain(":basis-unit");
  expect(last().text).toContain("minus sign to skip a value: <b>90 - 1 0</b>");
  await say("90 21"); expect(last().text).toContain("Unchanged: fat, carbs"); await tap(key("Apply"));
  expect((await store.getMeal(m.id))!.items[0].per100.kcal).toBe(90); expect(calls).toBe(0);
});

test("English macro errors, reentry and all-skipped input keep their context", async () => {
  await store.updateUser(2, { lang: "en" }); const m = await meal(); await tap(`meal:edit:${m.id}`); await tap(key("Творог · 128 g"));
  await say("- - - -"); expect(last().text).toContain("Macro input is not open");
  await tap(`meal:edit:${m.id}`); await tap(key("Творог · 128 g")); await tap(key("Macros"));
  await say("90 101"); expect(last().text).toContain("Check protein");
  await say("90"); expect(last().text).toContain("Changes are not saved yet");
  await tap(key("Enter again")); await say("- - - -");
  expect(last().text).toContain("All values are unchanged"); expect((await store.getMeal(m.id))!.items).toEqual(m.items); expect(calls).toBe(0);
});
