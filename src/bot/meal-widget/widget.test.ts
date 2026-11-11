import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createBot } from "../app";
import { createStore, type MealItem, type Store } from "../store";
import { migrate } from "../sql";
import { bunSql } from "../../local/bun-sql";
import type { LlmClient } from "../../core/llm";
import type { Session } from "../meal-editor-state";
import { mealWidgetHtml } from "./template";
import { widgetPages, jsonBytes, widgetCaptionText } from "./state";
import { texts } from "../i18n";

interface Call { method: string; text?: string; caption?: string; html?: string; message_id?: number; chat_data?: string; public_data?: string;
  reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }
let db: Database, dir: string, store: Store, bot: ReturnType<typeof createBot>, sent: Call[], seq: number, widgetId: number, modelCalls: number;
let failSend: boolean, failEdit: boolean, chatData: string, publicData: string;
let failTextSend: boolean;
let nativeKeys: Call["reply_markup"];
let labelText: string | null;
let parsedIntent: "log" | "info" | "weight" | "other", failOffer: boolean;
const now = new Date("2026-11-08T12:00:00Z");
const food = (label: string, grams = 100): MealItem => ({ label, name_en: label, state: "raw", food_id: null, food_name: null,
  match: "manual", grams, grams_estimated: false, per100: { kcal: 120, protein: 20, fat: 4, carbs: 3, fiber: 0 } });
const names = ["Куриная грудка без кожи", "Киноа, сухая", "Нут консервированный", "Помидоры черри", "Огурец свежий", "Перец сладкий красный",
  "Авокадо, мякоть", "Фета из овечьего молока", "Йогурт греческий 2%", "Лимонный сок", "Оливковое масло extra virgin", "Пита цельнозерновая"];
const state = () => JSON.parse(chatData);
const meta = () => JSON.parse(publicData);
const command = (action: string, path?: string) => `${meta().c}${action}${path === undefined ? "" : `:${path}`}`;
const nativeCommand = (action: string) => nativeKeys!.inline_keyboard.flat().find(b => b.callback_data.endsWith(`:${action}`))!.callback_data;
const nativeActions = () => nativeKeys!.inline_keyboard.flat().map(b => b.callback_data.split(":")[3]);
const nativeTap = (action: string, user = 1) => tap(nativeCommand(action), user, widgetId);
const messages = () => sent.filter(c => ["sendMessage", "sendWidget"].includes(c.method));
const llm: LlmClient = { model: "scripted", async json<T>(request: Parameters<LlmClient["json"]>[0]) {
  modelCalls++;
  const usage = { step: request.step, promptTokens: 0, completionTokens: 0, cost: 0, latencyMs: 0 };
  if (request.schemaName === "product") return { data: { name: null, name_en: null, basis: "per100", kcal: 128, protein: 20,
    fat: 4, carbs: 3, unit_key: null, unit_grams: null, state: null } as T, usage };
  if (request.step === "parse") return { data: { intent: parsedIntent, weight_kg: parsedIntent === "weight" ? 82 : null, edits: [], product_name: null, total_grams: null, servings: null,
    items: [{ label: "Сыр", original: request.user, name_en: "cheddar cheese", search: ["cheddar cheese"], state: "unknown", grams: 40,
      grams_estimated: false, count: null, unit: null, dish: null, label_text: labelText }] } as T, usage };
  const input = JSON.parse(request.user);
  return { data: { picks: input.items.map((x: { index: number; candidates: { id: string }[] }) => ({ index: x.index,
    food_id: x.candidates[0]?.id, db_food_id: x.candidates[0]?.id, own_id: null })) } as T, usage };
} };
function makeBot(mode: "text" | "widget" = "widget") {
  bot = createBot({ token: "test", sql: bunSql(db), llm, adminId: 1, mealUi: mode, now: () => now, limits: { perDay: 100, perMinute: 100 },
    botInfo: { id: 42, is_bot: true, first_name: "Bot", username: "test_bot" } as never });
  const captions = new Map<number, string>();
  bot.api.config.use(async (_prev, method, payload) => {
    const name = String(method);
    const p = payload as unknown as Call;
    const id = p.message_id ?? ++seq;
    sent.push({ ...p, method, message_id: id });
    if (failTextSend && name === "sendMessage")
      return { ok: false, error_code: 400, description: "Bad Request: text send failed" } as never;
    if (failOffer && name === "sendMessage" && p.text === texts("ru").mealUi.offer)
      return { ok: false, error_code: 400, description: "Bad Request: invitation unavailable" } as never;
    if (failSend && name === "sendWidget" || failEdit && name === "editMessageWidgetData")
      return { ok: false, error_code: 400, description: "Bad Request: unsupported widget" } as never;
    if (p.chat_data) chatData = p.chat_data;
    if (p.public_data) publicData = p.public_data;
    if (name === "sendWidget") widgetId = id;
    const signature = JSON.stringify([p.caption, p.reply_markup]);
    if (method === "editMessageCaption" && captions.get(id) === signature)
      return { ok: false, error_code: 400, description: "Bad Request: message is not modified" } as never;
    if (p.caption !== undefined) captions.set(id, signature);
    if ((name === "sendWidget" || name === "editMessageCaption") && p.reply_markup) nativeKeys = p.reply_markup;
    return { ok: true, result: ["sendMessage", "editMessageText", "sendWidget", "editMessageCaption"].includes(method)
      ? { message_id: id, date: 0, chat: { id: 1, type: "private" }, ...(p.text ? { text: p.text } : {}), ...(p.caption ? { caption: widgetCaptionText(p.caption) } : {}) }
      : true } as never;
  });
}
async function tap(data: string, user = 1, message = 10) {
  sent = [];
  await bot.handleUpdate({ update_id: ++seq, callback_query: { id: String(seq), from: { id: user, is_bot: false, first_name: "Test" },
    chat_instance: "test", data, message: { message_id: message, date: 0, chat: { id: user, type: "private" }, text: "card" } } } as never);
}
async function query(data: string, user = 1, message = widgetId, chat = user) {
  sent = [];
  await bot.handleUpdate({ update_id: ++seq, widget_query: { id: String(seq), from: { id: user, is_bot: false, first_name: "Test" },
    chat: { id: chat, type: "private" }, message_id: message, type: { type: "data" }, chat_instance: "test", data } } as never);
}
async function say(text: string, reply?: { id: number; caption: string }, user = 1) {
  sent = [];
  await bot.handleUpdate({ update_id: ++seq, message: { message_id: ++seq, date: 0, chat: { id: user, type: "private" },
    from: { id: user, is_bot: false, first_name: "Test" }, text,
    ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(/\s/)[0].length }] } : {}),
    ...(reply ? { reply_to_message: { message_id: reply.id, caption: reply.caption, date: 0, chat: { id: user, type: "private" } } } : {}) } } as never);
}
async function open(items = names.map(n => food(n)), user = 1) {
  const meal = await store.addMeal(user, "2026-11-08", now.getTime(), "meal", items);
  await tap(`meal:view:${meal.id}:0`, user);
  return meal;
}
beforeEach(async () => {
  sent = []; seq = 100; widgetId = 0; modelCalls = 0; failSend = false; failEdit = false; chatData = ""; publicData = ""; labelText = null;
  parsedIntent = "log"; failOffer = false;
  failTextSend = false;
  nativeKeys = undefined;
  dir = mkdtempSync(join(tmpdir(), "kbju-widget-"));
  copyFileSync(join(import.meta.dir, "../../../data/foods.sqlite"), join(dir, "test.sqlite"));
  db = new Database(join(dir, "test.sqlite")); await migrate(bunSql(db)); store = createStore(bunSql(db));
  for (const id of [1, 2, 3]) {
    await store.createUser({ id, first_name: "Test", lang: "ru", status: id === 3 ? "pending" : "approved" }, now.getTime());
    await store.updateUser(id, { profile: { sex: "male", age: 28, heightCm: 180, weightKg: 80, gymPerWeek: 4, activity: "sedentary", goal: "maintain", paceKgPerWeek: 0 } });
  }
  // Widget interaction scenarios use an explicitly opted-in user; default-mode cases clear this choice.
  await store.updateUser(1, { meal_ui: "widget" });
  makeBot();
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

test("enabling availability never opts anyone in, including the owner", async () => {
  await store.updateUser(1, { meal_ui: null });
  makeBot("text"); await open(); expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  makeBot(); await open(); expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect((await store.getUser(1))!.meal_ui).toBeNull();
  await open(undefined, 2); expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  await tap("ui:profile:widget");
  await open(); expect(sent.filter(c => c.method === "sendWidget")).toHaveLength(1);
  expect(state().i).toHaveLength(6); expect(state().n).toBe(2);
  expect(state().i[0]).toEqual(["0", names[0], "100 г", 120, 20, 4, 3]);
});
test("profile preferences let each user switch both ways and survive restart", async () => {
  await say("/profile", undefined, 2);
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().find(b => b.callback_data === "pf:meal-ui")!.text).toContain("Обычный текст");
  await tap("pf:meal-ui", 2);
  expect(sent.at(-1)!.text).toContain("Вид записей о еде");
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().map(b => b.text)).toContain("✓ Обычный текст");
  await tap("ui:profile:widget", 2);
  expect((await store.getUser(2))!.meal_ui).toBe("widget");
  expect((await store.getUser(1))!.meal_ui).toBe("widget");
  makeBot(); await say("сыр 40г", undefined, 2);
  expect(sent.filter(c => c.method === "sendWidget")).toHaveLength(1);
  expect(sent.some(c => c.text === texts("ru").mealUi.offer)).toBe(false);
  await tap("ui:profile:text", 2);
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().map(b => b.text)).toContain("✓ Обычный текст");
  makeBot(); await say("сыр 40г", undefined, 2);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect(sent.some(c => c.text === texts("ru").mealUi.offer)).toBe(false);
  expect(await store.mealsOfDay(2, "2026-11-08")).toHaveLength(2);
});
test("the invitation appears once before the food result without requiring a choice", async () => {
  await say("сыр 40г", undefined, 2);
  const replies = messages();
  expect(replies).toHaveLength(2);
  expect(replies[0].text).toBe(texts("ru").mealUi.offer);
  expect(replies[0].reply_markup!.inline_keyboard.flat().map(b => b.callback_data)).toEqual(["ui:offer:widget", "ui:offer:text"]);
  expect(replies[1].text).toContain("Сыр");
  expect(await store.mealsOfDay(2, "2026-11-08")).toHaveLength(1);
  expect(modelCalls).toBe(2);
  expect((await store.getUser(2))!.meal_ui_offer_at).toBe(now.getTime());
  expect((await store.getUser(2))!.pending_input).toBeNull();
  makeBot(); await say("сыр 40г", undefined, 2);
  expect(messages()).toHaveLength(1);
  expect(await store.mealsOfDay(2, "2026-11-08")).toHaveLength(2);
  await tap("ui:offer:widget", 2);
  expect(sent.at(-1)!.text).toContain("/profile → «Вид записей»");
  expect(messages()).toHaveLength(0);
  await say("сыр 40г", undefined, 2);
  expect(sent.filter(c => c.method === "sendWidget")).toHaveLength(1);
});
test("the owner also gets one invitation before making an explicit display choice", async () => {
  await store.updateUser(1, { meal_ui: null });
  await say("сыр 40г");
  expect(messages()[0].text).toBe(texts("ru").mealUi.offer);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect(messages()[1].text).toContain("Сыр");
  expect((await store.getUser(1))!.meal_ui_offer_at).toBe(now.getTime());
  makeBot(); await say("сыр 40г");
  expect(sent.some(c => c.text === texts("ru").mealUi.offer)).toBe(false);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect((await store.getUser(1))!.meal_ui).toBeNull();
  await tap("ui:offer:widget"); await say("сыр 40г");
  expect(sent.filter(c => c.method === "sendWidget")).toHaveLength(1);
  expect(sent.some(c => c.text === texts("ru").mealUi.offer)).toBe(false);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(3);
});
test("declining the invitation persists text mode and never offers it again", async () => {
  await say("сыр 40г", undefined, 2); await tap("ui:offer:text", 2);
  expect((await store.getUser(2))!.meal_ui).toBe("text");
  makeBot(); await say("сыр 40г", undefined, 2);
  expect(messages()).toHaveLength(1);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  await tap("ui:profile:widget", 2);
  await open(undefined, 2); const old = command("item", "0");
  await tap("ui:profile:text", 2); await query(old, 2);
  expect(sent.some(c => c.method === "sendMessage")).toBe(true);
  expect(meta().k).toBe("retired");
  expect(state().i).toEqual([]);
});
test("commands and non-food messages do not consume the invitation, info can trigger it", async () => {
  await say("/profile", undefined, 2);
  parsedIntent = "other"; await say("привет", undefined, 2);
  parsedIntent = "weight"; await say("мой вес 82", undefined, 2);
  expect((await store.getUser(2))!.meal_ui_offer_at).toBeNull();
  parsedIntent = "info"; await say("сколько кбжу в сыре", undefined, 2);
  expect(messages()[0].text).toBe(texts("ru").mealUi.offer);
  expect(await store.mealsOfDay(2, "2026-11-08")).toHaveLength(0);
  await say("/help", undefined, 3);
  expect((await store.getUser(3))!.meal_ui_offer_at).toBeNull();
});
test("English invitation and profile settings explain changing back", async () => {
  await store.updateUser(2, { lang: "en" });
  await say("cheese 40g", undefined, 2);
  expect(messages()[0].text).toBe(texts("en").mealUi.offer);
  expect(messages()[0].text).toContain("/profile → “Meal display”");
  await tap("ui:offer:widget", 2); expect(sent.at(-1)!.text).toContain("Cards enabled");
  await say("/profile", undefined, 2);
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().map(b => b.text)).toContain("Meal display: Cards");
  await tap("pf:meal-ui", 2);
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().map(b => b.text)).toContain("✓ Cards");
});
test("the global switch blocks opt-in and offers while preserving saved choices", async () => {
  makeBot("text"); await say("сыр 40г", undefined, 2);
  expect(messages()).toHaveLength(1); expect((await store.getUser(2))!.meal_ui_offer_at).toBeNull();
  await tap("pf:meal-ui", 2);
  expect(sent.at(-1)!.reply_markup!.inline_keyboard.flat().some(b => b.callback_data === "ui:profile:widget")).toBe(false);
  await tap("ui:offer:widget", 2);
  expect(sent.at(-1)!.text).toBe(texts("ru").mealUi.unavailable);
  expect((await store.getUser(2))!.meal_ui).toBeNull();
  makeBot(); await tap("ui:profile:widget", 2);
  makeBot("text"); await say("сыр 40г", undefined, 2);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect((await store.getUser(2))!.meal_ui).toBe("widget");
  await tap("ui:profile:text", 2);
  expect((await store.getUser(2))!.meal_ui).toBe("text");
});
test("a failed invitation cannot block or duplicate a meal and is not retried", async () => {
  failOffer = true; await say("сыр 40г", undefined, 2);
  expect(sent.some(c => c.text?.includes("Сыр"))).toBe(true);
  expect(await store.mealsOfDay(2, "2026-11-08")).toHaveLength(1);
  makeBot(); await say("сыр 40г", undefined, 2);
  expect(messages()).toHaveLength(1);
});
test("the invitation claim is atomic across concurrent handlers", async () => {
  const claims = await Promise.all([store.claimMealUiOffer(2, 100), store.claimMealUiOffer(2, 200)]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect((await store.getUser(2))!.meal_ui_offer_at).toBe(100);
});
test("new food is logged once and sent through the widget presentation", async () => {
  await say("сыр 40г");
  expect(sent.some(c => c.method === "sendWidget")).toBe(true);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
  expect(modelCalls).toBe(2);
});
test("values typed with a food use the widget and the shared save-for-future action", async () => {
  labelText = "128 ккал Б 20 Ж 4 У 3";
  await say(`сыр 40г, ${labelText}`);
  expect(sent.filter(c => c.method === "sendWidget")).toHaveLength(1);
  expect(meta().f.map((b: string[]) => b[1].split(":").at(-1))).toEqual(["remember", "only"]);
  expect(nativeActions()).toEqual(["remember", "only", "ask-add", "view", "delete"]);
  await nativeTap("remember");
  expect(await store.products(1)).toHaveLength(1);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
});
test("pages and selection update the same widget and always contain six nutrition rows", async () => {
  const meal = await open(), total = meal.total;
  await query(command("item", "0")); expect(meta().s).toBe("0"); expect(meta().a[0][0]).toBe("Количество/Вес");
  expect(state().i).toHaveLength(6); expect(messages()).toHaveLength(0);
  await query(command("page", "1")); expect(state().i.map((r: string[]) => r[1])).toEqual(names.slice(6));
  expect(state()).toMatchObject({ b: 7, e: 12, c: 12, n: 2 });
  expect(messages()).toHaveLength(0); expect((await store.getMeal(meal.id))!.total).toEqual(total);
  expect(sent.filter(c => c.method === "editMessageWidgetData").every(c => c.message_id === widgetId)).toBe(true);
  await query(command("page", "0")); expect(state().i).toHaveLength(6);
  expect(messages()).toHaveLength(0); // repeated caption is "not modified", not a reason to fall back
});
test("both languages keep meal totals and current-day progress inside the card without a text duplicate", async () => {
  for (const [index, lang] of (["ru", "en"] as const).entries()) {
    const user = index + 1;
    await store.updateUser(user, { lang, meal_ui: "widget", target: { min: 2100, max: 2300 } });
    await store.addMeal(user, "2026-11-08", now.getTime(), "earlier meal", [food("Earlier food")]);
    const meal = await open([food("Chicken", 200), food("Orzo", 50)], user);
    expect(state().t).toEqual([300, 50, 10, 7.5]);
    expect(state().d).toEqual([420, 2100, 2300]);
    expect(sent.find(c => c.method === "sendWidget")!.caption).toBe("");
    await query(command("view"), user);
    expect(state().v).toBe(true);
    expect(state().t).toEqual([300, 50, 10, 7.5]);
    expect(state().d).toEqual([420, 2100, 2300]);
    await query(command("item", "0"), user);
    await query(command("ask-quantity"), user);
    expect(sent.find(c => c.method === "editMessageCaption")!.caption).toBe(texts(lang).editor.askQuantity);
    await say("235 g", undefined, user);
    expect(state().t[0]).toBe(342);
    expect(state().d).toEqual([462, 2100, 2300]);
    expect(sent.find(c => c.method === "editMessageCaption")!.caption).not.toMatch(/blockquote|📊|Итого|Total/);
    expect(await store.mealsOfDay(user, meal.day)).toHaveLength(2);
    const old = await store.addMeal(user, "2026-11-07", now.getTime() - 86400000, "yesterday", [food("Yesterday")]);
    await tap(`meal:view:${old.id}:0`, user);
    expect(state().d).toBeUndefined();
    expect(state().t[0]).toBe(120);
  }
});
test("ordinary weight input edits one ingredient in place; undo shares the existing editor", async () => {
  const meal = await open();
  await query(command("item", "0")); await query(command("ask-quantity"));
  expect((await store.getUser(1))!.pending_input).toMatchObject({ kind: "editor", prompt_id: widgetId });
  await say("235 г");
  expect((await store.getMeal(meal.id))!.items.map(i => i.grams)).toEqual([235, ...Array(11).fill(100)]);
  expect(messages()).toHaveLength(0); expect(state().i[0][2]).toBe("235 г");
  await query(command("undo")); expect((await store.getMeal(meal.id))!.items).toEqual(meal.items); expect(modelCalls).toBe(0);
});
test("macros preview, a corrected preview, apply and save-for-future do not create new widgets", async () => {
  const meal = await open();
  await query(command("item", "0")); await query(command("macros"));
  await say("90 20 1 0"); expect((await store.getMeal(meal.id))!.items[0].per100.kcal).toBe(120);
  expect(meta().k).toBe("macro-confirm"); expect(messages()).toHaveLength(0);
  await say("100 21 2 1"); await query(command("apply-macros"));
  expect((await store.getMeal(meal.id))!.items[0].per100).toMatchObject({ kcal: 100, protein: 21, fat: 2, carbs: 1 });
  expect(messages()).toHaveLength(0); expect(meta().f.some((b: string[]) => b[1].endsWith(":remember"))).toBe(true);
  await query(command("remember")); expect(await store.products(1)).toHaveLength(1); expect(modelCalls).toBe(0);
});
test("stale Apply refreshes the card and cannot commit a superseded preview", async () => {
  const meal = await open(); await query(command("item", "0")); await query(command("macros"));
  await say("90 20 1 0"); const old = command("apply-macros");
  await say("100 21 2 1"); await query(old);
  expect((await store.getMeal(meal.id))!.items[0].per100.kcal).toBe(120);
  expect((await store.getUser(1))!.pending_input?.kind).toBe("editor");
});
test("explicit replies validate the caption snapshot, and a current caption is accepted", async () => {
  const meal = await open(); await query(command("item", "0")); await query(command("ask-quantity"));
  const pending = (await store.getUser(1))!.pending_input;
  if (pending?.kind !== "editor") throw new Error("no question");
  expect(pending.prompt_text).toBe(widgetCaptionText(sent.find(c => c.method === "editMessageCaption")!.caption!));
  expect(pending.prompt_text).not.toContain("<b>");
  await say("200 г", { id: widgetId, caption: "old caption" });
  expect((await store.getMeal(meal.id))!.items[0].grams).toBe(100);
  await say("200 г", { id: widgetId, caption: pending.prompt_text! });
  expect((await store.getMeal(meal.id))!.items[0].grams).toBe(200);
});
test("caption reply snapshots remove formatting but preserve escaped food names", () => {
  expect(widgetCaptionText('<b>Tomato &amp; &lt;b&gt;cheese&lt;/b&gt;</b>\n&#39;one&#39; &#x1f345;'))
    .toBe("Tomato & <b>cheese</b>\n'one' 🍅");
});
test("deletion and undo preserve the meal snapshot", async () => {
  const meal = await open(); await query(command("delete")); expect(await store.getMeal(meal.id)).toBeNull();
  expect(state().t).toEqual([0, 0, 0, 0]); expect(meta().f.some((b: string[]) => b[1].endsWith(":undo"))).toBe(true);
  await query(command("undo")); expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
});
test("the day view opens a widget and retains a working route back to the day", async () => {
  const meal = await store.addMeal(1, "2026-11-08", now.getTime(), "meal", [food("Курица")]);
  await tap(`dv:${meal.id}:2026-11-08`);
  expect(sent.some(c => c.method === "sendWidget")).toBe(true);
  expect(meta().g.some((b: string[]) => b[1].endsWith(":day"))).toBe(true);
  expect(nativeActions()).toContain("day");
  await nativeTap("day"); expect(sent.some(c => c.method === "sendMessage" && c.text?.includes("Курица"))).toBe(true);
});
test("external composition changes refresh stale widget actions without removing a different food", async () => {
  const meal = await open(), old = command("remove");
  const reversed = [...meal.items].reverse(); await store.updateMealItems(meal.id, reversed);
  await query(old); expect((await store.getMeal(meal.id))!.items).toEqual(reversed);
  expect(state().i[0][1]).toBe(names.at(-1));
});
test("English values, per-100-g mode and unknown unit weights keep consumed totals", async () => {
  await store.updateUser(1, { lang: "en" });
  const item = { ...food("Cookie", 200), count: 2, unit: "piece" as const, unit_grams_known: false,
    per_unit: { unit: "piece" as const, values: food("Cookie").per100 } };
  const meal = await open([item]); await query(command("view"));
  expect(state().t).toEqual([meal.total.kcal, meal.total.protein, meal.total.fat, meal.total.carbs]);
  expect(state().i[0][1]).toStartWith("† ");
  expect(sent.find(c => c.method === "editMessageCaption")!.caption).toContain("piece weight is unknown");
  expect(meta().v[0]).toBe("For this amount");
});
test("nested saved-dish ingredients keep their paths and other components", async () => {
  const parent = { ...food("Боул", 200), count: 1, unit: "serving" as const, recipe_serving_grams: 200,
    components: [food("Курица"), food("Орзо")] };
  const meal = await open([parent]); expect(state().i.map((r: string[]) => r[0])).toEqual(["0.0", "0.1"]);
  await query(command("item", "0.1")); await query(command("ask-quantity")); await say("50 г");
  expect((await store.getMeal(meal.id))!.items[0].components!.map(i => i.grams)).toEqual([100, 50]);
});
test("foreign sessions, copied commands in another message and unapproved users cannot edit", async () => {
  const meal = await open(), action = command("delete");
  await query(action, 2); await query(action, 1, widgetId + 1); await query(action, 3);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  expect(modelCalls).toBe(0);
});
test("turning the flag off survives a restart and old widgets open the text editor", async () => {
  const meal = await open(), old = command("delete"); makeBot("text");
  await query(old); expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  const card = sent.find(c => c.method === "sendMessage")!; expect(card.text).toContain("Итого");
  const edit = card.reply_markup!.inline_keyboard.flat().find(b => b.callback_data.endsWith(":edit"))!;
  await tap(edit.callback_data, 1, card.message_id);
  expect(sent.some(c => c.method === "editMessageText")).toBe(true);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
});
test("new widgets have no display switch outside the profile", async () => {
  await open();
  expect(nativeActions()).not.toContain("text");
  expect(meta().g.some((b: string[]) => b[1].endsWith(":text"))).toBe(false);
  await query(command("item", "0"));
  expect(nativeActions()).not.toContain("text");
  expect(nativeActions()).toContain("ask-add");
});
test("native meal controls remain visible during ingredient editing in both languages", async () => {
  for (const [index, lang] of (["ru", "en"] as const).entries()) {
    const user = index + 1;
    await store.updateUser(user, { lang, meal_ui: "widget" });
    const meal = await open(undefined, user), originalTotal = state().t;
    const expected = ["ask-add", "view", "save-meal", "delete"];
    expect(nativeActions()).toEqual(expected);
    expect(nativeKeys!.inline_keyboard.flat().map(b => b.text)).toEqual([
      texts(lang).editor.add, texts(lang).widget.per100, texts(lang).widget.saveMeal, texts(lang).widget.deleteMeal,
    ]);
    await query(command("item", "0"), user);
    expect(nativeActions()).toEqual(expected);
    expect(meta().a.map((b: string[]) => b[1].split(":")[3])).not.toContain("ask-add");
    await query(command("ask-quantity"), user);
    expect(nativeActions()).toEqual(expected);
    await say("235 g", undefined, user);
    expect(nativeActions()).toEqual([...expected, "undo"]);
    expect(state().t).not.toEqual(originalTotal);
    await nativeTap("undo", user);
    expect(state().t).toEqual(originalTotal);
    expect((await store.getMeal(meal.id))!.items[0].grams).toBe(100);
    await query(command("item", "0"), user);
    await nativeTap("view", user);
    expect(state().v).toBe(true);
    expect(state().t).toEqual(originalTotal);
    expect(nativeKeys!.inline_keyboard.flat().find(b => b.callback_data.endsWith(":view"))!.text).toBe(texts(lang).widget.perAmount);
    expect(messages()).toHaveLength(0);
    expect(sent.filter(c => c.method === "editMessageCaption").every(c => c.message_id === widgetId)).toBe(true);
  }
});
test("native add, save, delete and undo share the editor and never duplicate the meal", async () => {
  const meal = await open();
  await nativeTap("ask-add");
  expect(nativeActions()).toContain("cancel");
  expect(nativeActions()).toContain("delete");
  await say("сыр 40 г");
  expect((await store.getMeal(meal.id))!.items).toHaveLength(13);
  await nativeTap("save-meal"); await say("Большой обед");
  expect((await store.products(1)).some(p => p.name === "Большой обед")).toBe(true);
  // Naming keeps the meal toolbar on its original message.
  await nativeTap("delete");
  expect(await store.getMeal(meal.id)).toBeNull();
  expect(nativeActions()).toEqual(["undo"]);
  expect(messages()).toHaveLength(0);
  await nativeTap("undo");
  expect((await store.getMeal(meal.id))!.items).toHaveLength(13);
  expect(await store.mealsOfDay(1, meal.day)).toHaveLength(1);
  expect(nativeActions()).toContain("ask-add");
});
test("native meal controls enforce ownership, message binding, revisions and rollback", async () => {
  const meal = await open(), oldDelete = nativeCommand("delete"), message = widgetId;
  await tap(oldDelete, 2, message);
  await tap(oldDelete, 3, message);
  await tap(oldDelete, 1, message + 1);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  await query(command("item", "0"));
  await tap(oldDelete, 1, message);
  expect(await store.getMeal(meal.id)).not.toBeNull();
  expect(messages()).toHaveLength(0);
  const currentDelete = nativeCommand("delete");
  makeBot("text");
  await tap(currentDelete, 1, message);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  expect(sent.filter(c => c.method === "sendMessage")).toHaveLength(1);
  expect(nativeKeys!.inline_keyboard).toEqual([]);
  await tap(currentDelete, 1, message);
  expect(messages()).toHaveLength(0);
});
test("a legacy text button opens once and retired widget clicks never repeat the meal card", async () => {
  const meal = await open(), prefix = meta().c, legacy = `${prefix}text`;
  await tap(legacy, 1, widgetId);
  expect(messages()).toHaveLength(1);
  expect(sent.some(c => c.method === "editMessageText")).toBe(false);
  expect(meta().k).toBe("retired");
  expect(sent.find(c => c.method === "editMessageCaption")!.caption).toBe(texts("ru").widget.textOpened);
  for (const action of ["page:1", "item:0", "view", "delete", "text"]) {
    await query(`${prefix}${action}`); expect(messages()).toHaveLength(0);
    expect(sent.some(c => c.method === "editMessageWidgetData")).toBe(false);
  }
  makeBot(); await tap(legacy, 1, widgetId); expect(messages()).toHaveLength(0);
  await query(`${prefix}delete`); expect(messages()).toHaveLength(0);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
});
test("profile rollback opens one text card and ignores all later clicks on the old widget", async () => {
  const meal = await open(), prefix = meta().c;
  await tap("ui:profile:text");
  await query(`${prefix}delete`);
  expect(messages()).toHaveLength(1);
  await query(`${prefix}page:1`); expect(messages()).toHaveLength(0);
  await query(`${prefix}view`); expect(messages()).toHaveLength(0);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
});
test("widgets retired by an earlier version get their old controls removed without sending more cards", async () => {
  await open(); const old = command("page", "1"), id = Number(meta().c.split(":")[1]);
  const session = (await store.getProductDraft<Session>(id, 1))!;
  session.surface!.retired = true;
  await store.updateProductDraft(id, 1, session);
  makeBot(); await query(old);
  expect(messages()).toHaveLength(0);
  expect(sent.find(c => c.method === "editMessageCaption")!.reply_markup!.inline_keyboard).toEqual([]);
  expect((await store.getProductDraft<Session>(id, 1))!.surface!.retirementSynced).toBe(true);
  await query(old); expect(messages()).toHaveLength(0);
  expect(sent.some(c => c.method === "editMessageWidgetData")).toBe(false);
});
test("retired widget requests do not cancel an active question in the text editor", async () => {
  const meal = await open(), prefix = meta().c;
  await tap(`${prefix}text`, 1, widgetId);
  const card = sent.find(c => c.method === "sendMessage")!, message = card.message_id!;
  const action = (suffix: string) => sent.find(c => c.reply_markup?.inline_keyboard.flat().some(b => b.callback_data.endsWith(suffix)))!
    .reply_markup!.inline_keyboard.flat().find(b => b.callback_data.endsWith(suffix))!.callback_data;
  await tap(action(":edit"), 1, message);
  await tap(action(":item:0"), 1, message);
  await tap(action(":ask-quantity"), 1, message);
  const pending = (await store.getUser(1))!.pending_input;
  await query(`${prefix}page:1`); expect(messages()).toHaveLength(0);
  expect((await store.getUser(1))!.pending_input).toEqual(pending);
  await say("235 г");
  expect((await store.getMeal(meal.id))!.items[0].grams).toBe(235);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
});
test("concurrent legacy text requests create only one replacement", async () => {
  await open(); const legacy = command("text"), message = widgetId;
  await Promise.all([tap(legacy, 1, message), tap(legacy, 1, message)]);
  expect(messages()).toHaveLength(1);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
});
test("a failed text transition can be retried without losing the meal", async () => {
  const meal = await open(), legacy = command("text"), id = Number(meta().c.split(":")[1]);
  failTextSend = true;
  await expect(tap(legacy, 1, widgetId)).rejects.toThrow("text send failed");
  expect((await store.getProductDraft<Session>(id, 1))!.surface!.retired).toBe(false);
  failTextSend = false;
  await tap(legacy, 1, widgetId); expect(messages()).toHaveLength(1);
  await query(legacy); expect(messages()).toHaveLength(0);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
});
test("unsupported send and failed update fall back to text without duplicating or losing meals", async () => {
  failSend = true; const meal = await open(); expect(sent.some(c => c.method === "sendMessage" || c.method === "editMessageText")).toBe(true);
  expect(await store.mealsOfDay(1, "2026-11-08")).toHaveLength(1);
  failSend = false; await tap(`meal:view:${meal.id}:0`); failEdit = true;
  await query(command("item", "0")); expect(sent.some(c => c.method === "sendMessage")).toBe(true);
  expect((await store.getMeal(meal.id))!.items).toEqual(meal.items);
});
test("save-as-dish and add-product use existing shared flows", async () => {
  const meal = await open(); await query(command("ask-add")); await say("сыр 40 г");
  expect((await store.getMeal(meal.id))!.items).toHaveLength(13); expect(messages()).toHaveLength(0);
  await query(command("save-meal")); await say("Большой обед");
  expect((await store.products(1)).some(p => p.name === "Большой обед")).toBe(true);
});
test("both language documents fit raw and compressed Telegram budgets and contain no text fields", () => {
  for (const lang of ["ru", "en"] as const) {
    const html = mealWidgetHtml(lang);
    expect(new TextEncoder().encode(html).length).toBeLessThanOrEqual(32768);
    expect(deflateSync(html, { level: 9 }).length).toBeLessThanOrEqual(4096);
    expect(html).not.toMatch(/<(input|textarea|form|select)\b|fetch\(/);
    expect(() => new Function(html.match(/<script>([\s\S]*)<\/script>/)![1])).not.toThrow();
  }
});
test("long labels paginate by bytes, keep every ingredient, and never overflow the state", async () => {
  const items = names.map(n => food(n.repeat(3))); await open(items);
  expect(new TextEncoder().encode(chatData).length).toBeLessThanOrEqual(1024);
  expect(new TextEncoder().encode(publicData).length).toBeLessThanOrEqual(1024);
  const id = Number(meta().c.split(":")[1]);
  const session = (await store.getProductDraft<Session>(id, 1))!;
  const pages = widgetPages((await store.getUser(1))!, session);
  expect(pages.flat().map(r => r[1])).toEqual(items.map(i => i.label));
  expect(pages.every(p => p.length <= 6 && jsonBytes(p) <= 824)).toBe(true);
});
test("an ingredient larger than Telegram's state budget falls back without truncation", async () => {
  const label = "Длинное название ".repeat(100); await open([food(label)]);
  expect(sent.some(c => c.method === "sendWidget")).toBe(false);
  expect(sent.some(c => c.text?.includes(label))).toBe(true);
});
test("client renders macros, escapes labels, validates revisions and makes retired widgets inert", async () => {
  await open();
  const chat = state(), shared = meta();
  chat.i[0][1] = '<img src=x onerror="bad()">';
  let markup = "", plain = "", click = (_event: unknown) => {}, requests = 0;
  const root = {
    get innerHTML() { return markup; }, set innerHTML(value: string) { markup = value; plain = ""; },
    get textContent() { return plain; }, set textContent(value: string) { plain = value; markup = ""; },
    addEventListener(name: string, handler: (event: unknown) => void) { if (name === "click") click = handler; },
  }, status = { textContent: "" };
  const events = new Map<string, () => void>();
  const bridge = { chatData: JSON.stringify(chat), publicData: JSON.stringify(shared),
    onEvent: (name: string, fn: () => void) => events.set(name, fn), ready() {}, request() { requests++; return Promise.resolve(); } };
  const script = mealWidgetHtml("ru").match(/<script>([\s\S]*)<\/script>/)![1];
  new Function("window", "document", script)({ TelegramWidget: bridge }, { getElementById: (id: string) => id === "meal" ? root : status });
  expect(root.innerHTML.match(/<span class="nutrition">/g)).toHaveLength(6);
  expect(root.innerHTML).toContain("&lt;img"); expect(root.innerHTML).not.toContain('<img src=');
  expect(root.innerHTML).not.toContain('class="actions"');
  expect(root.innerHTML).toContain('class="total-number">Итого: 1');
  expect(root.innerHTML).toContain('class="daily"');
  expect(root.innerHTML).toContain('class="meter-fill"');
  expect(root.innerHTML).not.toContain("blockquote");
  const before = root.innerHTML;
  chat.r = 99; chat.i[0][1] = "Updated ingredient"; bridge.chatData = JSON.stringify(chat);
  events.get("chatDataChanged")!(); expect(root.innerHTML).toBe(before);
  shared.r = 99; bridge.publicData = JSON.stringify(shared); events.get("publicDataChanged")!();
  expect(root.innerHTML).toContain("Updated ingredient");
  shared.s = "0"; shared.k = "item";
  shared.a = [["Количество/Вес", shared.c + "ask-quantity"], ["КБЖУ", shared.c + "macros"], ["Удалить", shared.c + "remove"]];
  bridge.publicData = JSON.stringify(shared); events.get("publicDataChanged")!();
  expect(root.innerHTML).toContain('class="food selected"');
  expect(root.innerHTML).toContain('aria-expanded="true"');
  expect(root.innerHTML).toContain('class="actions"');
  expect(root.innerHTML).toContain("Количество/Вес");
  expect(root.innerHTML).toContain("КБЖУ");
  expect(root.innerHTML).toContain('class="daily"');
  expect(root.innerHTML).toContain('class="meter-fill"');
  expect(root.innerHTML).toContain('class="total-number"');
  expect(root.innerHTML).not.toContain('data-c="menu"');
  expect(root.innerHTML).not.toContain('class="bar"');
  expect(root.innerHTML).not.toContain(shared.c + "view");
  expect(root.innerHTML.match(/<span class="nutrition">/g)).toHaveLength(6);
  click({ target: { closest: () => ({ dataset: { c: "extra" } }) } });
  expect(requests).toBe(0);
  expect(root.innerHTML).toContain("Удалить");
  expect(root.innerHTML).toContain('class="actions extras"');
  expect(root.innerHTML).toContain('class="daily"');
  expect(root.innerHTML).toContain('class="meter-fill"');
  bridge.chatData = chatData; bridge.publicData = publicData; events.get("chatDataChanged")!();
  expect(root.innerHTML).toContain("Updated ingredient");
  chat.r = 100; shared.r = 100; shared.k = "retired"; shared.h = texts("ru").widget.textOpened;
  bridge.chatData = JSON.stringify(chat); bridge.publicData = JSON.stringify(shared); events.get("publicDataChanged")!();
  expect(root.textContent).toBe(texts("ru").widget.textOpened);
  expect(root.innerHTML).not.toContain("<button");
  click({ target: { closest: () => ({ dataset: { c: `${shared.c}delete` } }) } });
  expect(requests).toBe(0);
});
