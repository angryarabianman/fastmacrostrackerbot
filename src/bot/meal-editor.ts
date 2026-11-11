import { type Bot, InlineKeyboard } from "grammy";
import type { LlmClient } from "../core/llm";
import { dayKey } from "../core/days";
import { scale } from "../core/nutrition";
import { findUnit, gramsFor, type Product, type UnitKey } from "../core/products";
import { recognize } from "../core/recognize";
import { esc, amountText, num, productsView } from "./format";
import { texts } from "./i18n";
import { sendCard } from "./cards";
import { BotContext } from "./context";
import { editorText, type MealReply } from "./meal-editor-text";
import type { Input, Session } from "./meal-editor-state";
import type { EditorMessage, EditorPresentation } from "./meal-presentation";
import { entryUnits, isMacroSequence, parseMacroInput, quantityInput, unitNutrition, withMacros, withQuantity, withUnitWeight } from "./entry-values";
import { addItems, changeItem, inputAmount, itemAt, leaves, recipeItem, scaleItem } from "./meal-items";
import { personalSource, toMealItem, type Meal, type MealItem, type Store, type User } from "./store";

type Ctx = BotContext;
const HTML = { parse_mode: "HTML" as const };
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const fingerprint = (p: Product) => JSON.stringify([p.name, p.name_en, p.kind, p.state, p.per100, p.base_per100, p.units, p.recipe, p.total_grams, p.estimated, p.per_unit]);
interface Config {
  store: Store;
  llm: LlmClient;
  now: () => Date;
  limits: { perDay: number; perMinute: number };
  mealReply: MealReply;
  presentation?: EditorPresentation;
  saveMeal?: (ctx: Ctx, meal: Meal) => Promise<unknown>;
  showDay?: (ctx: Ctx, day: string) => Promise<unknown>;
  reportError: (ctx: Ctx, error: unknown, operation: string) => Promise<void>;
}
interface MealDisplay {
  day?: string;
  pendingProduct?: Session["pendingProduct"];
  path?: string;
  note?: string;
}

/** All editing callbacks carry a session revision; stale component indices can never edit the next food. */
export function installMealEditor(bot: Bot<Ctx>, cfg: Config) {
  const store = cfg.store;
  const activeInputs = new Set<number>();
  function editScreen(s: Session) {
    const entries = leaves(s.items);
    s.screen = entries.length === 1 ? "item" : "edit";
    if (entries.length === 1) {
      const { path, item } = entries[0];
      s.path = path; s.unit = unitNutrition(item)?.unit ?? item.unit ?? "piece";
      s.basis = unitNutrition(item) ? "per_unit" : "per100";
    }
  }
  async function logFailure(ctx: Ctx, error: unknown, operation: string) {
    const e = texts(ctx.user.lang).editor;
    if (error instanceof Error && [e.expired, e.conflict, e.lastIngredient].includes(error.message)) return;
    await cfg.reportError(ctx, error, operation);
  }
  const list = async (ctx: Ctx, edit = false) => {
    await store.updateUser(ctx.user.id, { pending_input: null });
    const products = await store.products(ctx.user.id);
    const kb = new InlineKeyboard();
    for (const p of products) kb.text(p.name, `pr:open:${p.id}`).row();
    const text = productsView(ctx.user.lang, products).replace(texts(ctx.user.lang).productsHint, texts(ctx.user.lang).editor.listHint);
    if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: kb });
    else await ctx.reply(text, { ...HTML, reply_markup: kb });
  };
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
    s.items = items; s.cardKind = "edited";
    s.screen = "card"; s.input = undefined;
    await saveSession(ctx.user, id, s);
  }
  async function render(ctx: Ctx, id: number, s: Session, send = false): Promise<EditorMessage | undefined> {
    const value = await current(ctx.user, s);
    if (!same(s, value)) { await ctx.reply(texts(ctx.user.lang).editor.conflict); return; }
    const view = await editorText(ctx.user, id, s, value, cfg.mealReply);
    const wasRetired = s.surface?.retired;
    const shown = await cfg.presentation?.render(ctx, { id, session: s, value, view });
    if (shown) return shown;
    const message = await sendCard(ctx, view.text, view.keyboard, !send && Boolean(ctx.callbackQuery?.message)
      && ctx.callbackQuery?.message?.message_id !== s.surface?.message);
    if (!wasRetired && s.surface?.retired) await cfg.presentation?.retire?.(ctx, id, s);
    return message;
  }
  async function open(ctx: Ctx, target: Session["target"], screen: Session["screen"] = "card", per100 = false,
    options: MealDisplay & { send?: boolean; cardKind?: Session["cardKind"] } = {}) {
    const u = ctx.user;
    const value = "meal" in target ? await store.getMeal(target.meal) : await ownProduct(u, target.product);
    if (!value || value.user_id !== u.id) { await ctx.reply(texts(u.lang).alreadyDeleted); return; }
    const items = "items" in value ? value.items : libraryItems(value);
    if (!items.length || items.some((i) => !i.per100)) return;
    const s: Session = { kind: "meal_editor", target, items, expected: "items" in value ? JSON.stringify(items) : fingerprint(value),
      revision: 0, at: cfg.now().getTime(), screen, per100, cardKind: options.cardKind,
      path: options.path ?? leaves(items)[0].path, logCount: 1, pendingProduct: options.pendingProduct, note: options.note };
    if (screen === "edit") editScreen(s);
    const id = await store.addProductDraft(u.id, s.at, s);
    await store.updateUser(u.id, { pending_input: null, pending_edit_meal: null });
    await render(ctx, id, s, options.send);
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
    if (s.screen === "edit") editScreen(s);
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
    const message = await render(ctx, id, s);
    if (!message) return;
    const promptId = message.message_id;
    await store.addProductDraft(ctx.user.id, cfg.now().getTime(), { kind: "editor_prompt", prompt_id: promptId, chat_id: ctx.chat!.id });
    await store.updateUser(ctx.user.id, { pending_input: { kind: "editor", session_id: id, revision: s.revision,
      prompt_id: promptId, prompt_text: message.text ?? message.caption, chat_id: ctx.chat!.id, at: cfg.now().getTime() }, pending_edit_meal: null });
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
  async function runAction(ctx: Ctx, id: number, revision: number, action: string, path?: string) {
    const u = ctx.user, t = texts(u.lang), e = t.editor;
    const s = await store.getProductDraft<Session>(id, u.id);
    if (!s || s.kind !== "meal_editor") return ctx.reply(e.unavailable);
    const value = await current(u, s);
    const pending = ctx.user.pending_input;
    if (action === "text") {
      // Legacy buttons and profile rollback may arrive more than once for the same widget.
      if (!s.surface) return;
      if (s.surface.retired) {
        if (!s.surface.retirementSynced) await cfg.presentation?.retire?.(ctx, id, s);
        return;
      }
      const previous = JSON.stringify(s);
      s.surface.retired = true;
      s.screen = "card"; s.input = undefined; s.macroDraft = undefined; s.pendingProduct = undefined;
      s.revision++; s.at = cfg.now().getTime();
      if (value && !same(s, value)) {
        s.items = "items" in value ? value.items : libraryItems(value);
        s.expected = "items" in value ? JSON.stringify(value.items) : fingerprint(value);
        s.undo = undefined;
      }
      if (!await store.claimProductDraft(id, u.id, previous, s)) return;
      try {
        await store.updateUser(u.id, { pending_input: null });
        const message = await render(ctx, id, s, true);
        await cfg.presentation?.retire?.(ctx, id, s);
        return message;
      } catch (error) {
        // Allow retry after a failed text send without overwriting a concurrent editor action.
        const claimed = JSON.stringify(s);
        s.surface.retired = false;
        await store.claimProductDraft(id, u.id, claimed, s);
        throw error;
      }
    }
    if (s.revision !== revision && same(s, value) && action === "apply-macros" && pending?.kind === "editor"
      && pending.session_id === id && pending.revision === s.revision
      && (s.input === "macros" || s.input === "piece" && s.resume === "macros")) return explainInput(ctx, e.previousMacroPreview);
    if (s.revision !== revision || !same(s, value)) return refresh(ctx, id, s, value, action);
    const previous = JSON.stringify(s);
    s.revision++;
    if (!await store.claimProductDraft(id, u.id, previous, s)) return;
    await store.updateUser(u.id, { pending_input: null });
    s.note = undefined;
    if (action !== "remember" && action !== "only") s.pendingProduct = undefined;
    try {
      if (action === "item") {
        s.path = path ?? ""; const item = itemAt(s.items, s.path); if (!item) return;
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
      else if (action === "page" && s.surface) {
        s.surface.page = Math.max(0, Math.trunc(Number(path) || 0)); s.screen = "card"; s.input = undefined;
      }
      else if (action === "save-meal" && value && "items" in value) {
        s.screen = "card"; await saveSession(u, id, s); await render(ctx, id, s);
        return cfg.saveMeal?.(ctx, value);
      }
      else if (action === "day" && "meal" in s.target && s.target.day) return cfg.showDay?.(ctx, s.target.day);
      else if (action === "edit") editScreen(s);
      else if (action === "card") s.screen = "card";
      else if (action === "cancel") {
        s.screen = s.input === "add" || s.input === "portions" ? "edit" : "item";
        if (s.screen === "edit") editScreen(s);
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
        const selected = itemAt(s.items, s.path)!, choice = selected.alternatives?.[Number(path)];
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
        if (!await showMeal(ctx, meal)) await sendCard(ctx, card.text, card.keyboard);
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
    } catch (error) {
      await logFailure(ctx, error, `callback:${action}`);
      await ctx.reply(error instanceof Error ? error.message : t.failed, HTML);
    }
  }

  // Widget-native buttons need the same message binding and rollback checks as HTML queries.
  cfg.presentation?.install(bot, { run: runAction });
  bot.callbackQuery(/^ux:(\d+):(\d+):([a-z-]+)(?::([\d.]+))?$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    return runAction(ctx, Number(ctx.match[1]), Number(ctx.match[2]), ctx.match[3], ctx.match[4]);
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
    // A reply can contain a snapshot of a previous screen even though its message id was reused.
    if (replied === pending.prompt_id && pending.prompt_text !== undefined
      && (ctx.message.reply_to_message?.text ?? ctx.message.reply_to_message?.caption) !== pending.prompt_text) return ctx.reply(e.expired);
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
    const operation = `input:${s.input ?? "unknown"}`;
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
    } catch (error) {
      await logFailure(ctx, error, operation);
      await ctx.reply(error instanceof Error && [e.expired, e.conflict].includes(error.message) ? error.message : t.failed, HTML);
    }
    finally { activeInputs.delete(ctx.user.id); }
  });
  async function showMeal(ctx: Ctx, meal: Meal, kind: "logged" | "edited" = "logged", options: MealDisplay = {}) {
    if (!cfg.presentation?.enabled(ctx.user)) return false;
    await open(ctx, { meal: meal.id, day: options.day }, "card", false, { ...options, send: true, cardKind: kind });
    return true;
  }
  return { showMeal };

}
