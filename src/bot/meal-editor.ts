import { type Bot, type Context, InlineKeyboard } from "grammy";
import type { LlmClient } from "../core/llm";
import { dayKey } from "../core/days";
import { scale } from "../core/nutrition";
import { findUnit, gramsFor, type Product, type UnitKey } from "../core/products";
import { recognize } from "../core/recognize";
import { esc, amountText, itemBlock, mealCard, num, productsView } from "./format";
import { texts } from "./i18n";
import { sendCard } from "./cards";
import { MACROS, entryUnits, isMacroSequence, parseMacroInput, quantityInput, unitNutrition, unitWeight, valuesIn, withMacros, withQuantity, withUnitWeight,
  type MacroBasis, type MacroPatch, type Quantity } from "./entry-values";
import { addItems, changeItem, inputAmount, itemAt, leaves, recipeItem, scaleItem } from "./meal-items";
import { mealTotal, personalSource, toMealItem, type Meal, type MealItem, type Store, type User } from "./store";

type Ctx = Context & { user: User };
const HTML = { parse_mode: "HTML" as const };
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const fingerprint = (p: Product) => JSON.stringify([p.name, p.name_en, p.kind, p.state, p.per100, p.base_per100, p.units, p.recipe, p.total_grams, p.estimated, p.per_unit]);
type Input = "weight" | "quantity" | "piece" | "macros" | "add" | "portions";
interface Session {
  kind: "meal_editor";
  target: { meal: number; day?: string } | { product: number };
  items: MealItem[];
  expected: string;
  revision: number;
  at: number;
  screen: "card" | "edit" | "item" | "macros" | "question" | "confirm" | "macro-confirm";
  per100: boolean;
  path: string;
  logCount: number;
  input?: Input;
  basis?: MacroBasis;
  unit?: UnitKey;
  quantityDraft?: Quantity;
  macroDraft?: { patch: MacroPatch; item?: MealItem };
  sourceDraft?: MealItem;
  resume?: "quantity" | "macros" | "source";
  note?: string;
  undo?: MealItem[];
  undoProduct?: Product;
  deletedMeal?: Meal;
  deletedProduct?: Product;
  pendingProduct?: Omit<Product, "id" | "user_id" | "last_used">;
  recipeExpected?: string;
}
interface Config {
  store: Store;
  llm: LlmClient;
  now: () => Date;
  limits: { perDay: number; perMinute: number };
  mealReply: (u: User, kind: "logged" | "edited", meal: Meal, per100?: boolean) => Promise<{ text: string; keyboard: InlineKeyboard }>;
}

/** All editing callbacks carry a session revision; stale component indices can never edit the next food. */
export function installMealEditor(bot: Bot<Ctx>, cfg: Config) {
  const store = cfg.store;
  const activeInputs = new Set<number>();
  const list = async (ctx: Ctx, edit = false) => {
    await store.updateUser(ctx.user.id, { pending_input: null });
    const products = await store.products(ctx.user.id);
    const kb = new InlineKeyboard();
    for (const p of products) kb.text(p.name, `pr:open:${p.id}`).row();
    const text = productsView(ctx.user.lang, products).replace(texts(ctx.user.lang).productsHint, texts(ctx.user.lang).editor.listHint);
    if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: kb });
    else await ctx.reply(text, { ...HTML, reply_markup: kb });
  };
  const cb = (id: number, s: Session, action: string, path?: string) => `ux:${id}:${s.revision}:${action}${path === undefined ? "" : `:${path}`}`;
  const ownProduct = async (u: User, id: number) => {
    const p = await store.getProduct(id);
    return p?.user_id === u.id ? p : null;
  };
  async function current(u: User, s: Session): Promise<Meal | Product | null> {
    if ("meal" in s.target) {
      const m = await store.getMeal(s.target.meal);
      return m?.user_id === u.id ? m : null;
    }
    return ownProduct(u, s.target.product);
  }
  function same(s: Session, value: Meal | Product | null) {
    return value ? s.expected === ("items" in value ? JSON.stringify(value.items) : fingerprint(value)) : Boolean(s.deletedMeal || s.deletedProduct);
  }
  async function saveSession(u: User, id: number, s: Session) {
    s.at = cfg.now().getTime();
    await store.updateProductDraft(id, u.id, s);
  }
  function libraryItems(p: Product): MealItem[] {
    if (p.kind === "recipe" && p.recipe?.length && p.per100) return [recipeItem(p)];
    if (!p.per100 && !p.base_per100) return [];
    const unit = p.per100 ? p.units.find((u) => u.grams === null) : undefined;
    return [{ label: p.name, name_en: p.name_en, state: p.state === "as_is" ? "unknown" : p.state, food_id: `my:${p.id}`, food_name: p.name,
      match: "personal", grams: 100, grams_estimated: false, per100: p.per100 ?? p.base_per100!, product_id: p.id,
      units: p.units, per_unit: p.per_unit ?? (unit ? { unit: unit.key, values: p.per100! } : null),
      ...(unit ? { count: 1, unit: unit.key, unit_grams_known: false } : {}) }];
  }
  async function saveRecipe(u: User, p: Product, parent: MealItem) {
    const unit = parent.count || 1;
    const portion = scaleItem(parent, 1 / unit);
    const oldPortion = p.units.find((x) => x.key === "serving")?.grams ?? p.total_grams ?? portion.grams;
    const factor = (p.total_grams ?? oldPortion) / oldPortion;
    return (await store.saveProduct(u.id, {
      kind: "recipe", name: p.name, name_en: p.name_en, state: p.state,
      per100: portion.per100, base_per100: p.base_per100,
      units: p.units.map((x) => x.key === "serving" || x.key === "piece" ? { ...x, grams: portion.grams } : x),
      recipe: portion.components!.map((x) => scaleItem(x, factor)), total_grams: portion.grams * factor,
      estimated: Boolean(parent.approx),
    }, cfg.now().getTime())).product;
  }
  async function commit(ctx: Ctx, id: number, s: Session, items: MealItem[], undo = true, product?: Product) {
    const latest = await store.getProductDraft<Session>(id, ctx.user.id);
    if (!latest || latest.revision !== s.revision) throw new Error(texts(ctx.user.lang).editor.expired);
    const value = await current(ctx.user, s);
    if (!same(s, value)) throw new Error(texts(ctx.user.lang).editor.conflict);
    if (undo) s.undo = copy(s.items);
    if (value && "items" in value) {
      if (items.length) {
        const m = await store.updateMealItems(value.id, items);
        s.expected = JSON.stringify(m.items);
        items = m.items;
      } else {
        s.deletedMeal = value;
        await store.deleteMeal(value.id);
      }
    } else if (value && "kind" in value) {
      if (!items.length) throw new Error(texts(ctx.user.lang).editor.lastIngredient);
      let p: Product;
      if (value.kind === "recipe") p = await saveRecipe(ctx.user, value, items[0]);
      else {
        if (undo) s.undoProduct = value;
        p = await store.replaceProduct(product ?? { ...value, per100: value.per100 === null && items[0].match !== "manual" ? null : items[0].per100, units: entryUnits(items[0]),
          per_unit: unitNutrition(items[0]), estimated: Boolean(items[0].approx), last_used: cfg.now().getTime() });
      }
      s.expected = fingerprint(p);
    }
    s.items = items;
    s.screen = "card"; s.input = undefined;
    await saveSession(ctx.user, id, s);
  }
  async function render(ctx: Ctx, id: number, s: Session, send = false) {
    const u = ctx.user, t = texts(u.lang), e = t.editor;
    const kb = new InlineKeyboard();
    const b = (label: string, action: string, path?: string) => kb.text(label, cb(id, s, action, path)).row();
    const selected = itemAt(s.items, s.path);
    const value = await current(u, s);
    if (!same(s, value)) { await ctx.reply(e.conflict); return; }
    let body = "";
    if (s.screen === "card" && (s.deletedMeal || s.deletedProduct)) {
      body = t.deleted;
      if ("meal" in s.target && s.target.day) kb.text(t.toDay, `dv:day:${s.target.day}`).row();
      if ("product" in s.target) kb.text(e.listBack, "pr:list").row();
    } else if (s.screen === "macro-confirm") {
      const draft = s.macroDraft, changed = draft?.item;
      if (!draft || !changed || !selected) return;
      const unit = s.unit ?? "piece", basis = s.basis ?? "per100";
      const values = valuesIn(changed, basis, unit)!;
      body = `<b>${esc(selected.label)} · ${e.checkMacros}</b>\n\n<b>${basis === "per100" ? e.per100 : e.perUnit(t.units[unit])}</b>\n` +
        e.values(num(u.lang, values.kcal, 1), num(u.lang, values.protein, 1), num(u.lang, values.fat, 1), num(u.lang, values.carbs, 1)) +
        `\n\n<b>${e.inAmount(amountText(u.lang, changed))}</b>\n` + itemBlock(u.lang, changed);
      const retained = MACROS.filter((key) => draft.patch[key] === undefined).map((key) => e.fields[key]);
      if (retained.length) body += `\n\n<i>${e.retained(retained.join(", "))}</i>`;
      body += `\n\n${e.macroPreview}`;
      kb.text(e.apply, cb(id, s, "apply-macros")).text(e.revise, cb(id, s, "revise-macros")).row();
      b(t.btnFixCancel, "cancel");
    } else if (s.screen === "item" || s.screen === "macros" || s.screen === "question" && selected && !["add", "portions"].includes(s.input ?? "")) {
      if (!selected) return;
      const unit = s.unit ?? selected.unit ?? "piece";
      body = itemBlock(u.lang, selected);
      if (s.screen === "item") {
        const grams = unitWeight(selected, unit);
        if (grams) body += `\n${e.pieceWeight(t.units[unit], `${num(u.lang, grams, 2)} ${t.g}`)}`;
      }
      if (s.screen === "question") {
        if (s.input === "macros") {
          const perUnit = s.basis === "per_unit";
          const current = valuesIn(selected, s.basis ?? "per100", unit);
          body = `<b>${esc(selected.label)} · ${perUnit ? e.perUnit(t.units[unit]) : e.per100}</b>\n\n` +
            (current ? e.values(num(u.lang, current.kcal, 1), num(u.lang, current.protein, 1), num(u.lang, current.fat, 1), num(u.lang, current.carbs, 1)) : e.needUnitWeight) + `\n\n${e.askMacros}`;
          kb.text(`${perUnit ? "" : "✓ "}${e.per100}`, cb(id, s, "basis-grams"))
            .text(`${perUnit ? "✓ " : ""}${e.perUnit(t.units[unit])}`, cb(id, s, "basis-unit")).row();
          for (const [i, a] of (selected.alternatives ?? []).entries()) if (a.product_id) b(t.btnByMine, "source", String(i));
        } else if (s.input === "piece") body = e.askPiece(esc(selected.label), t.units[unit]);
        else {
          const grams = unitWeight(selected, unit);
          body = `<b>${esc(selected.label)}</b>\n${e.currentAmount(amountText(u.lang, selected))}\n\n${e.askQuantity}`;
          if (grams) body += `\n${e.pieceWeight(t.units[unit], `${num(u.lang, grams, 2)} ${t.g}`)}`;
          b(e.unitWeight(t.units[unit]), "ask-piece");
        }
      } else {
        kb.text(e.macros, cb(id, s, "macros")).text(e.quantity, cb(id, s, "ask-quantity")).row();
        kb.text(t.btnDelete, cb(id, s, "product" in s.target && value && "kind" in value && value.kind === "food" ? "delete-product" : "remove"))
          .text(t.back, cb(id, s, "edit")).row();
      }
    } else if (s.screen === "confirm") {
      const parent = s.items[0];
      body = e.recipeQuestion(esc(parent.label));
      b(e.confirmRecipe, "confirm-recipe"); b(t.btnFixCancel, "card");
    } else {
      if (value && "items" in value) body = (await cfg.mealReply(u, "edited", value, s.per100)).text;
      else if (value) {
        const items = s.items.map((i) => scaleItem(i, s.screen === "edit" ? 1 : s.logCount));
        body = `<i>${value.kind === "recipe" ? e.savedTitle : t.savedMark}</i>\n\n` +
          mealCard(u.lang, "info", items, mealTotal(items), undefined, s.per100).replace(/^🔎 <b>[^\n]+<\/b>\n\n/, "");
      }
      if (s.screen === "edit") {
        if (value && "kind" in value && value.kind === "recipe") body += `\n\n<i>${e.editServing}</i>`;
        body += `\n\n<b>${e.editTitle}</b>`;
        for (const x of leaves(s.items)) b(`${x.item.label} · ${amountText(u.lang, x.item)}`, "item", x.path);
        if (!(value && "kind" in value && value.kind === "food")) b(e.add, "ask-add");
        if (s.items.length === 1 && s.items[0].components?.length) b(e.portions, "ask-portions");
        b(t.back, "card");
      } else if (s.screen !== "question") {
        if ("product" in s.target && value && "kind" in value && value.kind === "recipe") {
          b(e.logPortions(num(u.lang, s.logCount, 2)), "log");
          if ("kind" in value && value.kind === "recipe") b(e.portions, "ask-portions");
        }
        b(t.btnEdit, "edit");
        if ("meal" in s.target) b(t.btnDelete, "delete");
        else b(t.btnDelete, "delete-product");
        b(s.per100 ? e.perAmount : e.per100, "view");
        if ("meal" in s.target && s.items.length > 1) kb.text(t.btnSaveDish, `rc:${s.target.meal}`).row();
        if (s.items.length === 1 && s.items[0].components?.length && "meal" in s.target) b(e.updateRecipe, "update-recipe");
        if ("meal" in s.target && s.target.day) kb.text(t.toDay, `dv:day:${s.target.day}`).row();
        if ("product" in s.target) kb.text(e.listBack, "pr:list").row();
      }
    }
    if (s.screen === "question") {
      if (s.input === "add" || s.input === "portions") body += `\n\n${s.input === "add" ? e.askAdd : e.askAmount}`;
      b(t.btnFixCancel, "cancel");
    }
    if (s.note) body += `\n\n${esc(s.note)}`;
    if (s.undo) b(e.undo, "undo");
    if (s.pendingProduct) {
      body += `\n\n<b>${t.saveQuestion(esc(s.pendingProduct.name))}</b>`;
      b(t.btnRemember, "remember"); b(t.btnOnlyNow, "only");
    }
    return sendCard(ctx, body, kb, !send && Boolean(ctx.callbackQuery?.message));
  }
  async function open(ctx: Ctx, target: Session["target"], screen: Session["screen"] = "card", per100 = false) {
    const u = ctx.user;
    const value = "meal" in target ? await store.getMeal(target.meal) : await ownProduct(u, target.product);
    if (!value || value.user_id !== u.id) { await ctx.reply(texts(u.lang).alreadyDeleted); return; }
    const items = "items" in value ? value.items : libraryItems(value);
    if (!items.length || items.some((i) => !i.per100)) return;
    const s: Session = { kind: "meal_editor", target, items, expected: "items" in value ? JSON.stringify(items) : fingerprint(value),
      revision: 0, at: cfg.now().getTime(), screen, per100, path: leaves(items)[0].path, logCount: 1 };
    const id = await store.addProductDraft(u.id, s.at, s);
    await store.updateUser(u.id, { pending_input: null, pending_edit_meal: null });
    await render(ctx, id, s);
    return { id, session: s };
  }
  /** Old messages stay usable, but their indexed actions must never run against a changed composition. */
  async function refresh(ctx: Ctx, id: number, s: Session, value: Meal | Product | null, action: string) {
    if (!value && !s.deletedMeal && !s.deletedProduct) return ctx.reply(texts(ctx.user.lang).alreadyDeleted);
    const previous = JSON.stringify(s);
    if (value && !same(s, value)) {
      s.items = "items" in value ? value.items : libraryItems(value);
      s.expected = "items" in value ? JSON.stringify(value.items) : fingerprint(value);
      s.path = leaves(s.items)[0]?.path ?? "0";
      s.undo = undefined; s.undoProduct = undefined;
      s.deletedMeal = undefined; s.deletedProduct = undefined;
    }
    s.screen = !value || ["card", "view", "log", "undo"].includes(action) ? "card" : "edit";
    if (action === "view") s.per100 = !s.per100;
    s.input = undefined; s.pendingProduct = undefined; s.recipeExpected = undefined; s.note = undefined;
    s.macroDraft = undefined; s.quantityDraft = undefined; s.sourceDraft = undefined; s.resume = undefined;
    s.revision++; s.at = cfg.now().getTime();
    if (!await store.claimProductDraft(id, ctx.user.id, previous, s)) return;
    await store.updateUser(ctx.user.id, { pending_input: null, pending_edit_meal: null });
    await render(ctx, id, s);
  }
  async function overLimit(ctx: Ctx) {
    const u = ctx.user, at = cfg.now(), t = texts(u.lang);
    if (await store.messagesToday(u.id, dayKey(at, u.tz)) >= cfg.limits.perDay) { await ctx.reply(t.limitDay(cfg.limits.perDay)); return true; }
    if (await store.callsSince(u.id, at.getTime() - 60000) >= cfg.limits.perMinute) { await ctx.reply(t.limitMinute); return true; }
    return false;
  }
  async function ask(ctx: Ctx, id: number, s: Session, input: Input, screen: "question" | "macro-confirm" = "question") {
    s.input = input; s.screen = screen;
    await saveSession(ctx.user, id, s);
    // A fresh message id lets explicit replies to an earlier question be rejected without ForceReply.
    const promptId = await render(ctx, id, s, true);
    if (!promptId) return;
    await store.addProductDraft(ctx.user.id, cfg.now().getTime(), { kind: "editor_prompt", prompt_id: promptId, chat_id: ctx.chat!.id });
    await store.updateUser(ctx.user.id, { pending_input: { kind: "editor", session_id: id, revision: s.revision,
      prompt_id: promptId, chat_id: ctx.chat!.id, at: cfg.now().getTime() }, pending_edit_meal: null });
  }
  /** Errors belong to the same input mode, so replying to them is as valid as replying to its question. */
  async function explainInput(ctx: Ctx, text: string) {
    const before = (await store.getUser(ctx.user.id))?.pending_input;
    const message = await ctx.reply(text, HTML);
    const pending = (await store.getUser(ctx.user.id))?.pending_input;
    if (before?.kind === "editor" && pending?.kind === "editor" && pending.session_id === before.session_id
      && pending.revision === before.revision && pending.prompt_id === before.prompt_id) {
      await store.addProductDraft(ctx.user.id, cfg.now().getTime(), { kind: "editor_prompt", prompt_id: message.message_id, chat_id: ctx.chat!.id });
      await store.updateUser(ctx.user.id, { pending_input: { ...pending, reply_ids: [...(pending.reply_ids ?? []), message.message_id] } });
    }
  }
  function productFor(item: MealItem): Omit<Product, "id" | "user_id" | "last_used"> {
    const generic = item.match === "db" || item.match === "cache";
    return { kind: "food", name: item.label, name_en: item.name_en, per100: generic ? null : item.per100, base_per100: generic ? item.per100 : null,
      state: item.state === "raw" || item.state === "dry" ? item.state : "as_is", units: entryUnits(item), per_unit: unitNutrition(item),
      recipe: null, total_grams: null, estimated: Boolean(item.approx) };
  }
  async function applyItem(ctx: Ctx, id: number, s: Session, item: MealItem, remember = false) {
    await commit(ctx, id, s, changeItem(s.items, s.path, item));
    s.note = texts(ctx.user.lang).editor.updated;
    if (remember && !("product" in s.target && (await ownProduct(ctx.user, s.target.product))?.kind === "food")) s.pendingProduct = productFor(item);
    s.macroDraft = undefined; s.quantityDraft = undefined; s.sourceDraft = undefined; s.resume = undefined;
  }
  bot.command("products", (ctx) => list(ctx));
  bot.callbackQuery("pr:list", async (ctx) => { await ctx.answerCallbackQuery(); await list(ctx, true); });
  bot.callbackQuery(/^pr:open:(\d+)$/, async (ctx) => { await ctx.answerCallbackQuery(); await open(ctx, { product: Number(ctx.match[1]) }); });
  bot.callbackQuery(/^(?:meal:del|dv:d):(\d+)(?::(\d{4}-\d{2}-\d{2}))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const opened = await open(ctx, { meal: Number(ctx.match[1]), day: ctx.match[2] });
    if (!opened) return;
    await commit(ctx, opened.id, opened.session, []);
    await render(ctx, opened.id, opened.session);
  });
  bot.callbackQuery(/^meal:fix:(\d+)(?::(\d{4}-\d{2}-\d{2}))?$/, async (ctx, next) => {
    const m = await store.getMeal(Number(ctx.match[1]));
    if (!m || m.user_id !== ctx.user.id || !m.items.some((i) => i.components)) return next();
    await ctx.answerCallbackQuery(); await open(ctx, { meal: m.id, day: ctx.match[2] }, "edit");
  });
  bot.callbackQuery(/^mi:(\d+):(\d+)(?::(\d{4}-\d{2}-\d{2}|x))?$/, async (ctx, next) => {
    const m = await store.getMeal(Number(ctx.match[1]));
    if (!m || m.user_id !== ctx.user.id || !m.items[Number(ctx.match[2])]?.components) return next();
    await ctx.answerCallbackQuery(); await open(ctx, { meal: m.id, day: ctx.match[3] === "x" ? undefined : ctx.match[3] }, "edit");
  });
  bot.callbackQuery(/^meal:edit:(\d+)$/, async (ctx) => { await ctx.answerCallbackQuery(); await open(ctx, { meal: Number(ctx.match[1]) }, "edit"); });
  bot.callbackQuery(/^dv:e:(\d+):(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    await ctx.answerCallbackQuery(); await open(ctx, { meal: Number(ctx.match[1]), day: ctx.match[2] }, "edit");
  });
  bot.callbackQuery(/^meal:view:(\d+):(0|1)(?::(\d{4}-\d{2}-\d{2}))?$/, async (ctx) => {
    await ctx.answerCallbackQuery(); await open(ctx, { meal: Number(ctx.match[1]), day: ctx.match[3] }, "card", ctx.match[2] === "1");
  });
  bot.callbackQuery(/^ux:(\d+):(\d+):([a-z-]+)(?::([\d.]+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const id = Number(ctx.match[1]), u = ctx.user, t = texts(u.lang), e = t.editor;
    const s = await store.getProductDraft<Session>(id, u.id);
    if (!s || s.kind !== "meal_editor") return ctx.reply(e.unavailable);
    const action = ctx.match[3];
    const value = await current(u, s);
    const pending = ctx.user.pending_input;
    if (s.revision !== Number(ctx.match[2]) && same(s, value) && action === "apply-macros" && pending?.kind === "editor"
      && pending.session_id === id && pending.revision === s.revision
      && (s.input === "macros" || s.input === "piece" && s.resume === "macros")) return explainInput(ctx, e.previousMacroPreview);
    if (s.revision !== Number(ctx.match[2]) || !same(s, value)) return refresh(ctx, id, s, value, action);
    const previous = JSON.stringify(s);
    s.revision++;
    if (!await store.claimProductDraft(id, u.id, previous, s)) return;
    await store.updateUser(u.id, { pending_input: null });
    s.note = undefined;
    if (action !== "remember" && action !== "only") s.pendingProduct = undefined;
    try {
      if (action === "item") {
        s.path = ctx.match[4]; const item = itemAt(s.items, s.path); if (!item) return;
        s.screen = "item"; s.unit = unitNutrition(item)?.unit ?? item.unit ?? "piece";
        s.basis = unitNutrition(item) ? "per_unit" : "per100";
      }
      else if (action === "macros" || action === "revise-macros") {
        const item = itemAt(s.items, s.path)!;
        if (action === "macros") { s.unit = unitNutrition(item)?.unit ?? item.unit ?? "piece"; s.basis = unitNutrition(item) ? "per_unit" : "per100"; }
        s.macroDraft = undefined;
        return await ask(ctx, id, s, "macros");
      }
      else if (action === "basis-grams" || action === "basis-unit") {
        s.basis = action === "basis-unit" ? "per_unit" : "per100"; s.macroDraft = undefined;
        return await ask(ctx, id, s, "macros");
      }
      else if (action === "apply-macros" && s.macroDraft?.item) {
        await applyItem(ctx, id, s, s.macroDraft.item, true);
      }
      else if (action === "edit" || action === "card") s.screen = action;
      else if (action === "cancel") {
        s.screen = s.input === "add" || s.input === "portions" ? "edit" : "item";
        s.input = undefined; s.macroDraft = undefined; s.quantityDraft = undefined; s.sourceDraft = undefined; s.resume = undefined;
      }
      else if (action === "ask-piece") { s.resume = undefined; return await ask(ctx, id, s, "piece"); }
      else if (action === "ask-quantity" || action === "ask-weight") {
        s.quantityDraft = undefined; s.resume = undefined;
        const library = "product" in s.target && value && "kind" in value && value.kind === "food";
        return await ask(ctx, id, s, library ? "piece" : "quantity");
      }
      else if (action === "ask-add" || action === "ask-portions") return await ask(ctx, id, s, action === "ask-add" ? "add" : "portions");
      else if (action === "view") { s.per100 = !s.per100; s.screen = "card"; }
      else if (action === "remove") {
        const selected = itemAt(s.items, s.path)!;
        await commit(ctx, id, s, changeItem(s.items, s.path, null)); s.note = e.removed(selected.label);
      } else if (action === "delete") { await commit(ctx, id, s, []); s.note = t.deleted; }
      else if (action === "undo" && s.undo) {
        if (s.deletedProduct) {
          if (!await store.restoreProduct(s.deletedProduct)) throw new Error(e.conflict);
          s.expected = fingerprint(s.deletedProduct); s.deletedProduct = undefined;
        }
        if (s.deletedMeal) { await store.restoreMeal(s.deletedMeal); s.expected = JSON.stringify(s.deletedMeal.items); s.deletedMeal = undefined; }
        const before = s.undo;
        if (s.undoProduct) {
          const restored = await store.replaceProduct(s.undoProduct);
          s.expected = fingerprint(restored); s.items = before; s.screen = "card"; s.undoProduct = undefined;
        } else await commit(ctx, id, s, before, false);
        s.undo = undefined; s.note = e.undone;
      } else if (action === "source") {
        const selected = itemAt(s.items, s.path)!, choice = selected.alternatives?.[Number(ctx.match[4])];
        if (!choice || selected.components) return;
        const product = choice.product_id ? await ownProduct(u, choice.product_id) : null;
        const next: MealItem = { ...selected, label: choice.product_id ? choice.label : selected.parsed_label ?? selected.label,
          per100: choice.per100, food_id: choice.ref, food_name: choice.label, product_id: choice.product_id ?? null,
          per_unit: choice.per_unit ?? (product && JSON.stringify(product.per100) === JSON.stringify(choice.per100) ? product.per_unit : null) ?? null,
          units: choice.units ?? entryUnits(selected),
          match: choice.product_id ? "personal" : "db", approx: undefined,
          alternatives: [{ ref: selected.food_id ?? "estimate", label: selected.food_name ?? selected.label,
            per100: selected.per100, ...(selected.product_id ? { product_id: selected.product_id } : {}),
            units: entryUnits(selected), per_unit: unitNutrition(selected) }] };
        if (selected.count && selected.unit && choice.units) {
          const grams = gramsFor(selected.count, selected.unit, choice.units);
          if (grams !== null) {
            next.grams = grams;
            next.unit_grams_known = findUnit(selected.unit, choice.units)?.grams !== null;
            next.grams_estimated = false;
            if (!next.unit_grams_known && !next.per_unit) next.per_unit = { unit: selected.unit, values: next.per100 };
          }
        }
        if (selected.count && selected.unit && selected.unit_grams_known === false && !choice.units && !next.per_unit) {
          s.sourceDraft = next; s.resume = "source"; s.unit = selected.unit;
          return await ask(ctx, id, s, "piece");
        }
        await commit(ctx, id, s, changeItem(s.items, s.path, next)); s.note = e.updated;
      } else if (action === "remember" && s.pendingProduct) {
        const { product } = await store.saveProduct(u.id, s.pendingProduct, cfg.now().getTime());
        const selected = itemAt(s.items, s.path)!;
        await commit(ctx, id, s, changeItem(s.items, s.path, { ...selected, product_id: product.id, label: product.name, match: "personal" }), false);
        s.pendingProduct = undefined; s.note = e.updated;
      } else if (action === "only") { s.pendingProduct = undefined; s.screen = "card"; }
      else if (action === "log" && "product" in s.target) {
        const p = await ownProduct(u, s.target.product);
        if (!p?.per100) return;
        const at = cfg.now();
        const meal = await store.addMeal(u.id, dayKey(at, u.tz), at.getTime(), `${p.name} × ${s.logCount}`, s.items.map((i) => scaleItem(i, s.logCount)));
        await store.touchProduct(p.id, at.getTime());
        const card = await cfg.mealReply(u, "logged", meal);
        await saveSession(u, id, s);
        await render(ctx, id, s);
        await sendCard(ctx, card.text, card.keyboard);
        return;
      } else if (action === "update-recipe") {
        const p = s.items.length === 1 && s.items[0].product_id ? await ownProduct(u, s.items[0].product_id) : null;
        if (!p || p.kind !== "recipe") return;
        s.recipeExpected = fingerprint(p); s.screen = "confirm";
      } else if (action === "confirm-recipe") {
        const p = await ownProduct(u, s.items[0].product_id!);
        if (!p || p.kind !== "recipe" || fingerprint(p) !== s.recipeExpected) throw new Error(e.conflict);
        await saveRecipe(u, p, s.items[0]); s.screen = "card"; s.note = e.futureOnly; s.recipeExpected = undefined;
      } else if (action === "delete-product" && "product" in s.target) {
        const p = await ownProduct(u, s.target.product);
        if (!p) return;
        s.deletedProduct = p; s.undo = copy(s.items); s.undoProduct = undefined; s.items = []; s.screen = "card";
        await store.deleteProduct(s.target.product, u.id);
      }
      await saveSession(u, id, s); await render(ctx, id, s);
    } catch (error) { await ctx.reply(error instanceof Error ? error.message : t.failed, HTML); }
  });

  // Plain messages answer the active mode; explicit replies must belong to that exact question.
  bot.on("message:text", async (ctx, next) => {
    const pending = ctx.user.pending_input;
    const replied = ctx.message.reply_to_message?.message_id;
    if (pending?.kind !== "editor") {
      if (replied && await store.isEditorPrompt(ctx.user.id, ctx.chat.id, replied)) return ctx.reply(texts(ctx.user.lang).editor.expired);
      if (!pending && ctx.user.profile && !ctx.user.onboarding && isMacroSequence(ctx.message.text))
        return ctx.reply(texts(ctx.user.lang).editor.macrosNotOpen, HTML);
      return next();
    }
    const t = texts(ctx.user.lang), e = t.editor, text = ctx.message.text.trim();
    if (text.startsWith("/")) { await store.updateUser(ctx.user.id, { pending_input: null }); return next(); }
    if (ctx.chat.id !== pending.chat_id || replied && replied !== pending.prompt_id && !pending.reply_ids?.includes(replied)) return ctx.reply(e.expired);
    const s = await store.getProductDraft<Session>(pending.session_id, ctx.user.id);
    if (!s || s.kind !== "meal_editor" || s.revision !== pending.revision) {
      await store.updateUser(ctx.user.id, { pending_input: null }); return ctx.reply(e.expired);
    }
    const value = await current(ctx.user, s);
    if (!same(s, value)) {
      await store.updateUser(ctx.user.id, { pending_input: null });
      return refresh(ctx, pending.session_id, s, value, "edit");
    }
    if (activeInputs.has(ctx.user.id)) return ctx.reply(t.limitMinute);
    activeInputs.add(ctx.user.id);
    const checkInput = async () => {
      const user = await store.getUser(ctx.user.id);
      const p = user?.pending_input;
      if (p?.kind !== "editor" || p.session_id !== pending.session_id || p.revision !== pending.revision || p.prompt_id !== pending.prompt_id)
        throw new Error(e.expired);
    };
    try {
      await checkInput();
      const input = s.input, selected = itemAt(s.items, s.path);
      let followup: Input | undefined;
      if (input === "weight" || input === "quantity") {
        if (!selected) return ctx.reply(e.expired);
        const quantity = quantityInput(text);
        if (!quantity) return await explainInput(ctx, e.invalidQuantity);
        // A piece typed about bread slices means one of those slices, not a whole loaf.
        if ("count" in quantity && quantity.unit === "piece" && selected.unit && ["slice", "scoop", "serving"].includes(selected.unit)) quantity.unit = selected.unit;
        const changed = withQuantity(selected, quantity);
        if (!changed) {
          s.quantityDraft = quantity; s.resume = "quantity";
          s.unit = "count" in quantity ? quantity.unit : unitNutrition(selected)?.unit ?? selected.unit ?? "piece";
          followup = "piece";
        } else {
          await applyItem(ctx, pending.session_id, s, changed);
          s.note = e.quantityChanged(selected.label, amountText(ctx.user.lang, selected), amountText(ctx.user.lang, changed));
        }
      } else if (input === "piece" && selected) {
        const grams = inputAmount(text, true);
        if (grams === null) return await explainInput(ctx, e.invalidWeight);
        const changed = withUnitWeight(selected, s.unit ?? "piece", grams);
        if (s.resume === "macros" && s.macroDraft) {
          const candidate = withMacros(changed, s.macroDraft.patch, s.basis ?? "per100", s.unit ?? "piece");
          if (!candidate) return await explainInput(ctx, e.invalidWeight);
          s.macroDraft.item = candidate; s.screen = "macro-confirm"; s.resume = undefined;
        } else if (s.resume === "source" && s.sourceDraft) {
          await applyItem(ctx, pending.session_id, s, withUnitWeight(s.sourceDraft, s.unit ?? "piece", grams));
        } else {
          const item = s.quantityDraft ? withQuantity(changed, s.quantityDraft) : changed;
          if (!item) return await explainInput(ctx, e.invalidQuantity);
          await applyItem(ctx, pending.session_id, s, item, true);
        }
      } else if (input === "portions") {
        const amount = inputAmount(text, false);
        if (amount === null) return await explainInput(ctx, e.invalidAmount);
        if ("product" in s.target) { s.logCount = amount; s.screen = "card"; }
        else {
          const parent = s.items[0];
          if (!parent.recipe_serving_grams) return ctx.reply(e.expired);
          const ratio = amount / (parent.count ?? parent.grams / parent.recipe_serving_grams);
          await commit(ctx, pending.session_id, s, [scaleItem(parent, ratio)]); s.note = e.updated;
        }
      } else if (input === "macros" && selected) {
        const basis = s.basis ?? "per100", unit = s.unit ?? selected.unit ?? "piece";
        const result = parseMacroInput(text, basis);
        if ("error" in result) return await explainInput(ctx, result.error === "format" ? e.invalidMacros
          : result.error === "range" ? e.macroOutOfRange(e.fields[result.field], result.max) : e.macroErrors[result.error]);
        const patch = result.patch;
        if (!Object.keys(patch).length) {
          s.screen = "item"; s.note = e.macrosUnchanged;
          s.macroDraft = undefined; s.quantityDraft = undefined; s.sourceDraft = undefined; s.resume = undefined;
        } else {
          const candidate = withMacros(selected, patch, basis, unit);
          s.macroDraft = { patch, ...(candidate ? { item: candidate } : {}) };
          if (candidate) s.screen = "macro-confirm";
          else { s.resume = "macros"; s.unit = unit; followup = "piece"; }
        }
      } else if (input === "add") {
        if (await overLimit(ctx)) return;
        const at = cfg.now();
        const r = await recognize(text, { llm: cfg.llm, foods: store.foods(), personal: personalSource(store, ctx.user.id), labelLang: ctx.user.lang });
        await store.recordCall(ctx.user.id, dayKey(at, ctx.user.tz), at.getTime(), r.usage.reduce((a, x) => a + x.cost, 0));
        await checkInput();
        if (r.intent !== "log" || !r.items.length || r.items.some((i) => i.parsed.label_text)) return await explainInput(ctx, e.addFailed);
        const additions = await store.snapshotMealItems(ctx.user.id, r.items.map(toMealItem));
        await commit(ctx, pending.session_id, s, addItems(s.items, additions)); s.note = e.updated;
      }
      await checkInput();
      const latest = await store.getProductDraft<Session>(pending.session_id, ctx.user.id);
      if (!latest || latest.revision !== s.revision) return ctx.reply(e.expired);
      const previous = JSON.stringify(latest);
      s.revision++; s.input = undefined;
      if (!await store.claimProductDraft(pending.session_id, ctx.user.id, previous, s)) return ctx.reply(e.expired);
      await store.updateUser(ctx.user.id, { pending_input: null });
      await store.addEvent({ user_id: ctx.user.id, at: cfg.now().getTime(), kind: "msg", name: `editor:${input}`, text: null });
      if (s.screen === "card" && "meal" in s.target && s.items.some((i) => i.components) && !s.pendingProduct) s.note = `${s.note ?? e.updated}\n${e.currentOnly}`;
      await saveSession(ctx.user, pending.session_id, s);
      if (followup) await ask(ctx, pending.session_id, s, followup);
      else if (s.screen === "macro-confirm") await ask(ctx, pending.session_id, s, "macros", "macro-confirm");
      else await render(ctx, pending.session_id, s, true);
    } catch (error) { await ctx.reply(error instanceof Error && [e.expired, e.conflict].includes(error.message) ? error.message : t.failed, HTML); }
    finally { activeInputs.delete(ctx.user.id); }
  });
}
