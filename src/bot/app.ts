import { Bot, InlineKeyboard, InputFile } from "grammy";
import { dayKey, localTime, weekDays } from "../core/days";
import { aliasKey } from "../core/food-repo";
import { isConnectionError, type LlmClient } from "../core/llm";
import { dailyNorm } from "../core/norms";
import { cookedRatio, recognize } from "../core/recognize";
import { calcRange, type Range, weekSummary } from "../core/week";
import { applyEdits, mergeRetyped } from "./edits";
import {
  type CardKind, esc, macrosLine, macroTargets, mealButton, mealCard, num, productDetails, productsView, recipeCard, profileCard, progressLine, rangeText, todayView, weekView,
} from "./format";
import { langOf, texts } from "./i18n";
import { buttonName, KEEP_EVENTS_DAYS, STATS_DAYS, statsView } from "./stats";
import { type Theme, weekCaption, weekSvg } from "./week-image";
import * as onboarding from "./onboarding";
import type { Sql } from "./sql";
import { type Alternative, createStore, type Meal, type MealItem, personalSource, type StatEvent, toMealItem, type User } from "./store";
import { parseProductInfo } from "../core/product-info";
import { installMealEditor } from "./meal-editor";
import { sendCard } from "./cards";
import { logPollingFailures, measureUpdates, resilientCallbacks, TELEGRAM_TIMEOUT_SECONDS } from "./telegram";
import { sharesWord } from "../core/text";
import { applyFactor, findUnit, gramsFor, type Ingredient, infoToProduct, needsCookedConversion, type Product, type ProductInfo, recipeNutrition, unitForEntry } from "../core/products";
import { rounded, scale } from "../core/nutrition";
import { BotContext } from "./context";
import { createMealWidget } from "./meal-widget";
import { widgetIngress, widgetQuery } from "./meal-widget/api";
import { createMealUiPreferences } from "./meal-widget/preferences";
import { processingFeedback } from "./processing";


/** How long «Изменить вес или продукты» waits for the fix. */
const FIX_MINUTES = 10;
export interface BotConfig {
  token: string;
  sql: Sql;
  llm: LlmClient;
  /** Telegram id of the person who approves access; null until configured */
  adminId: number | null;
  limits: { perDay: number; perMinute: number };
  now?: () => Date;
  /** Widget availability switch. User preferences apply only while this is widget. */
  mealUi?: "text" | "widget";
  /** SVG → PNG for the /week picture; without it /week is sent as text */
  renderPng?: (svg: string) => Promise<Uint8Array>;
  /** skips the getMe call on start; used by tests */
  botInfo?: ConstructorParameters<typeof Bot>[1] extends infer O ? (O extends { botInfo?: infer B } ? B : never) : never;
}

type Ctx = BotContext;

const HTML = { parse_mode: "HTML" as const };
const DAY_MS = 86_400_000;
/** A day key inside callback data: "2026-11-06". */
const DAY = String.raw`\d{4}-\d{2}-\d{2}`;
/** Telegram's built-in 🎉 message effect (private chats only), shown when the first profile is done. */
const CONFETTI_EFFECT = "5046509860389126442";

export function createBot(cfg: BotConfig) {
  const bot = new Bot<Ctx>(cfg.token, { ContextConstructor: BotContext, client: { timeoutSeconds: TELEGRAM_TIMEOUT_SECONDS }, ...(cfg.botInfo ? { botInfo: cfg.botInfo } : {}) });
  bot.api.config.use(logPollingFailures);
  bot.use(widgetIngress);
  const s = createStore(cfg.sql);
  const foods = s.foods();
  const aliases = s.aliases();
  const now = cfg.now ?? (() => new Date());
  const mealUi = createMealUiPreferences({ mode: cfg.mealUi, store: s, now });

  // ---------- usage statistics, for the admin's hidden /stats ----------

  let pruned = false;
  /** Statistics never break the bot: a failed write is only logged. */
  async function track(userId: number, kind: StatEvent["kind"], name: string, text: string | null = null) {
    try {
      const at = now().getTime();
      if (!pruned) {
        pruned = true;
        await s.pruneEvents(at - KEEP_EVENTS_DAYS * DAY_MS);
      }
      await s.addEvent({ user_id: userId, at, kind, name, text });
    } catch (e) {
      console.error("stats write failed", e);
    }
  }
  /** A problem keeps the user's message (if it was one), so the admin can read what went wrong. */
  const problem = (ctx: Ctx, name: string) => track(ctx.user.id, "problem", name, ctx.message?.text ?? null);
  async function answerProblem(ctx: Ctx, name: string, text: string, extra: Parameters<Ctx["reply"]>[1] = HTML) {
    await problem(ctx, name);
    return ctx.reply(text, extra);
  }

  const who = (u: User) => esc([u.first_name, u.username ? `@${u.username}` : null, `id ${u.id}`].filter(Boolean).join(" · "));

  // ---------- user loading and access ----------

  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot || (ctx.chat && ctx.chat.type !== "private")) return;
    if (cfg.adminId === null) {
      await ctx.reply(texts(langOf(ctx.from.language_code)).adminNotConfigured(ctx.from.id), HTML);
      return;
    }
    let user = await s.getUser(ctx.from.id);
    if (!user) {
      const isAdmin = ctx.from.id === cfg.adminId;
      user = await s.createUser(
        { id: ctx.from.id, username: ctx.from.username, first_name: ctx.from.first_name, lang: langOf(ctx.from.language_code), status: isAdmin ? "approved" : "pending" },
        now().getTime(),
      );
      if (!isAdmin) {
        const t = texts((await s.getUser(cfg.adminId))?.lang ?? "ru");
        await bot.api.sendMessage(cfg.adminId, t.adminRequest(who(user)), {
          ...HTML,
          reply_markup: new InlineKeyboard().text(t.approve, `acc:ok:${user.id}`).text(t.reject, `acc:no:${user.id}`),
        });
      }
    } else if (user.id === cfg.adminId && user.status !== "approved") {
      await s.updateUser(user.id, { status: "approved" });
      user.status = "approved";
    }
    ctx.user = user;
    await next();
  });

  bot.use(measureUpdates<Ctx>((ctx, timing) => track(ctx.user.id, "problem", "slow_reply", JSON.stringify(timing))));
  bot.use(resilientCallbacks<Ctx>());

  // admin decisions come before the access gate (the admin is always approved anyway)
  bot.callbackQuery(/^acc:(ok|no):(\d+)$/, async (ctx) => {
    if (ctx.user.id !== cfg.adminId) return ctx.answerCallbackQuery();
    const target = await s.getUser(Number(ctx.match[2]));
    if (!target) return ctx.answerCallbackQuery();
    const t = texts(ctx.user.lang);
    const ok = ctx.match[1] === "ok";
    await s.updateUser(target.id, { status: ok ? "approved" : "rejected" });
    await ctx.editMessageText(ok ? t.approvedAdmin(who(target)) : t.rejectedAdmin(who(target)), HTML);
    await ctx.answerCallbackQuery();
    if (ok) {
      const ob = onboarding.start();
      await s.updateUser(target.id, { onboarding: ob });
      const q = onboarding.ask(target.lang, ob, now());
      await bot.api.sendMessage(target.id, texts(target.lang).approvedUser, HTML);
      await bot.api.sendMessage(target.id, q.text, { ...HTML, reply_markup: q.keyboard });
    }
  });

  bot.use(async (ctx, next) => {
    const t = texts(ctx.user.lang);
    if (ctx.user.status === "approved") return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery();
    await ctx.reply(ctx.user.status === "pending" ? t.pending : t.closed);
  });

  const feedback = processingFeedback<Ctx>(ctx => texts(ctx.user.lang).processing);
  bot.use((ctx, next) => ctx.user.profile && !ctx.user.onboarding ? feedback(ctx, next) : next());

  // any command abandons a half-done profile edit, so the next message is not taken as its answer
  bot.use(async (ctx, next) => {
    if (ctx.callbackQuery?.data && !ctx.callbackQuery.data.startsWith("ux:") && ctx.user.pending_input?.kind === "editor") {
      await s.updateUser(ctx.user.id, { pending_input: null });
      ctx.user.pending_input = null;
    }
    if (ctx.message?.text?.startsWith("/") && (ctx.user.onboarding?.edit || ctx.user.pending_input)) {
      await s.updateUser(ctx.user.id, { ...(ctx.user.onboarding?.edit ? { onboarding: null } : {}), pending_input: null });
      if (ctx.user.onboarding?.edit) ctx.user.onboarding = null;
      ctx.user.pending_input = null;
    }
    await next();
  });

  // every button and command; onboarding buttons are a one-time flow and would only crowd the stats
  bot.use(async (ctx, next) => {
    const data = ctx.callbackQuery?.data ?? widgetQuery(ctx)?.data;
    const cmd = ctx.message?.text?.match(/^\/(\w+)/)?.[1];
    if (data && !data.startsWith("ob:")) await track(ctx.user.id, "btn", buttonName(data));
    else if (cmd && !(cmd === "stats" && ctx.user.id === cfg.adminId)) await track(ctx.user.id, "cmd", `/${cmd}`);
    await next();
  });

  // hidden: not in the command menu or /help, and for anyone but the admin it is just an unknown command
  bot.command("stats", async (ctx, next) => {
    if (ctx.user.id !== cfg.adminId) return next();
    const at = now().getTime();
    await s.pruneEvents(at - KEEP_EVENTS_DAYS * DAY_MS);
    const events = await s.eventsSince(at - STATS_DAYS * DAY_MS);
    await ctx.reply(statsView(ctx.user.lang, events, await s.listUsers(), ctx.user.tz), HTML);
  });

  // ---------- onboarding ----------

  async function askNext(ctx: Ctx, ob: ReturnType<typeof onboarding.start>) {
    const q = onboarding.ask(ctx.user.lang, ob, now());
    const opts = { ...HTML, reply_markup: q.keyboard };
    if (q.effect) {
      try {
        return await ctx.reply(q.text, { ...opts, message_effect_id: CONFETTI_EFFECT });
      } catch (e) {
        // an effect Telegram does not accept must not cost the user the message itself
        console.error("message effect failed, sending without it", e);
      }
    }
    await ctx.reply(q.text, opts);
  }

  /** First time: from the language question. Starting over: the language is kept. */
  async function startOnboarding(ctx: Ctx) {
    const ob = onboarding.start(ctx.user.profile ? ctx.user.lang : undefined);
    await s.updateUser(ctx.user.id, { onboarding: ob });
    await askNext(ctx, ob);
  }

  // ---------- profile card: edit one field at a time ----------

  function profileKeyboard(user: User) {
    const t = texts(user.lang);
    const kb = new InlineKeyboard();
    onboarding.EDITABLE.forEach((step, i) => {
      kb.text(t.fieldButtons[step], `pf:edit:${step}`);
      if (i % 3 === 2) kb.row();
    });
    return kb.row().text(mealUi.profileLabel(user), "pf:meal-ui").row().text(t.redo, "pf:redo");
  }

  const profileMessage = (u: User) => ({
    text: profileCard(u.lang, u.profile!, u.tz, u.target !== null, dailyNorm(u.profile!), rangeOf(u), now()),
    keyboard: profileKeyboard(u),
  });
  mealUi.install(bot);

  /** A question of the edit flow, with a way back to the card. */
  function editQuestion(u: User, ob: ReturnType<typeof onboarding.start>) {
    const q = onboarding.ask(u.lang, ob, now());
    return { text: q.text, keyboard: (q.keyboard ?? new InlineKeyboard()).row().text(texts(u.lang).back, "pf:cancel") };
  }

  async function saveEdit(u: User, ob: ReturnType<typeof onboarding.start>) {
    const done = onboarding.finished(ob);
    if (!done) return;
    await s.updateUser(u.id, { profile: done.profile, tz: done.tz, target: done.target, onboarding: null });
    Object.assign(u, { profile: done.profile, tz: done.tz, target: done.target, onboarding: null });
  }

  bot.callbackQuery(/^pf:edit:(\w+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const step = ctx.match[1] as onboarding.Step;
    if (!u.profile || !onboarding.EDITABLE.includes(step)) return;
    const ob = onboarding.editField(u, step);
    await s.updateUser(u.id, { onboarding: ob });
    const q = editQuestion(u, ob);
    await ctx.editMessageText(q.text, { ...HTML, reply_markup: q.keyboard });
  });

  bot.callbackQuery("pf:cancel", async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    await s.updateUser(u.id, { onboarding: null });
    u.onboarding = null;
    if (!u.profile) return;
    const m = profileMessage(u);
    await ctx.editMessageText(m.text, { ...HTML, reply_markup: m.keyboard });
  });

  bot.callbackQuery("pf:redo", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup();
    await startOnboarding(ctx);
  });

  async function advance(ctx: Ctx, ob: ReturnType<typeof onboarding.start>) {
    const step = onboarding.nextStep(ob);
    if (step) {
      const next = { ...ob, step };
      await s.updateUser(ctx.user.id, { onboarding: next });
      return askNext(ctx, next);
    }
    const done = onboarding.finished(ob);
    if (!done) return startOnboarding(ctx); // should not happen; start over rather than save half a profile
    await s.updateUser(ctx.user.id, { profile: done.profile, tz: done.tz, target: done.target, onboarding: null });
    Object.assign(ctx.user, { profile: done.profile, tz: done.tz, target: done.target, onboarding: null });
    const L = ctx.user.lang;
    const range = rangeOf(ctx.user);
    const m = macroTargets(dailyNorm(done.profile), range);
    await ctx.reply(texts(L).normSummary(rangeText(L, range), m.protein, m.fat, m.carbs), HTML);
    await ctx.reply(texts(L).help, HTML);
  }

  bot.callbackQuery(/^ob:(\w+):(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const ob = ctx.user.onboarding;
    const next = ob && onboarding.answerChoice(ob, ctx.match[1], ctx.match[2]);
    if (!next) return;
    if (next.draft.lang && next.draft.lang !== ctx.user.lang) {
      await s.updateUser(ctx.user.id, { lang: next.draft.lang });
      ctx.user.lang = next.draft.lang;
    }
    if (next.edit) {
      const step = onboarding.nextStep(next);
      if (step) {
        const ob = { ...next, step };
        await s.updateUser(ctx.user.id, { onboarding: ob });
        const q = editQuestion(ctx.user, ob);
        return ctx.editMessageText(q.text, { ...HTML, reply_markup: q.keyboard });
      }
      await saveEdit(ctx.user, next);
      const m = profileMessage(ctx.user);
      return ctx.editMessageText(m.text, { ...HTML, reply_markup: m.keyboard });
    }
    await ctx.editMessageReplyMarkup(); // drop the buttons of the answered question
    await advance(ctx, next);
  });

  // ---------- commands ----------

  bot.command("start", async (ctx) => {
    if (!ctx.user.profile) return startOnboarding(ctx);
    await ctx.reply(texts(ctx.user.lang).help, HTML);
  });
  bot.command("help", (ctx) => ctx.reply(texts(ctx.user.lang).help, HTML));
  bot.command("profile", async (ctx) => {
    const u = ctx.user;
    if (!u.profile) return startOnboarding(ctx);
    const m = profileMessage(u);
    await ctx.reply(m.text, { ...HTML, reply_markup: m.keyboard });
  });

  // ---------- norm ----------

  /** The user's own norm, or one calculated from the profile. Never adjusted by what was eaten on other days. */
  const rangeOf = (u: User): Range => u.target ?? calcRange(dailyNorm(u.profile!).kcal);

  async function weekOf(u: User, today: string) {
    const days = weekDays(today);
    const totals = await s.dayTotals(u.id, days[0], days[6]);
    const eatenByDay = Object.fromEntries(Object.entries(totals).map(([d, t]) => [d, t.kcal]));
    return { week: weekSummary({ today, range: rangeOf(u), eatenByDay }), totals };
  }

  const eatenOn = async (u: User, day: string) => (await s.dayTotals(u.id, day, day))[day]?.kcal ?? 0;

  bot.command("today", async (ctx) => {
    const u = ctx.user;
    if (!u.profile) return ctx.reply(texts(u.lang).needProfile);
    const screen = await dayScreen(u, dayKey(now(), u.tz));
    await ctx.reply(screen.text, { ...HTML, reply_markup: screen.keyboard });
  });

  /** The /week picture with its caption and the theme switch; null when there is no renderer or it failed. */
  async function weekPhoto(u: User, today: string, theme: Theme) {
    if (!cfg.renderPng) return null;
    const { week, totals } = await weekOf(u, today);
    const data = { lang: u.lang, today, week, totals, norm: dailyNorm(u.profile!), range: rangeOf(u) };
    try {
      const png = await cfg.renderPng(weekSvg(data, theme));
      const t = texts(u.lang).week;
      const other: Theme = theme === "dark" ? "light" : "dark";
      return {
        photo: new InputFile(png, "week.png"),
        caption: weekCaption(data),
        keyboard: new InlineKeyboard().text(other === "dark" ? t.dark : t.light, `wk:theme:${other}:${today}`),
      };
    } catch (e) {
      console.error("week picture failed", e);
      await track(u.id, "problem", "week_picture");
      return null;
    }
  }

  bot.command("week", async (ctx) => {
    const u = ctx.user;
    if (!u.profile) return ctx.reply(texts(u.lang).needProfile);
    const today = dayKey(now(), u.tz);
    const pic = await weekPhoto(u, today, u.theme ?? "light");
    if (pic) return ctx.replyWithPhoto(pic.photo, { caption: pic.caption, ...HTML, reply_markup: pic.keyboard });
    const { week, totals } = await weekOf(u, today);
    await ctx.reply(weekView(u.lang, today, week, totals, dailyNorm(u.profile), rangeOf(u)), HTML);
  });

  // the picture is redrawn in place for the week it showed; the choice is kept for the next /week
  bot.callbackQuery(new RegExp(`^wk:theme:(light|dark):(${DAY})$`), async (ctx) => {
    const u = ctx.user;
    if (!u.profile) return ctx.answerCallbackQuery();
    const theme = ctx.match[1] as Theme;
    await s.updateUser(u.id, { theme });
    u.theme = theme;
    // a picture of an earlier week keeps its own days; this week's is refreshed up to today
    const today = dayKey(now(), u.tz);
    const shown = ctx.match[2];
    const pic = await weekPhoto(u, weekDays(shown).includes(today) ? today : shown, theme);
    if (pic) await ctx.editMessageMedia({ type: "photo", media: pic.photo, caption: pic.caption, ...HTML }, { reply_markup: pic.keyboard });
    await ctx.answerCallbackQuery();
  });

  const editor = installMealEditor(bot, { store: s, llm: cfg.llm, now, limits: cfg.limits, mealReply,
    presentation: createMealWidget({ mode: cfg.mealUi, store: s, mealReply }),
    saveMeal: askDishName,
    showDay: async (ctx, day) => {
      const screen = await dayScreen(ctx.user, day);
      return ctx.reply(screen.text, { ...HTML, reply_markup: screen.keyboard });
    },
    reportError: async (ctx, error, operation) => {
      // Provider errors can contain credentials or payloads: keep only safe diagnostics and the user's problem input.
      const details = { operation, errorType: error instanceof Error ? error.name : typeof error };
      console.error("meal editor failed", details);
      await track(ctx.user.id, "problem", "editor_error", JSON.stringify({ ...details, input: ctx.message?.text ?? ctx.callbackQuery?.data ?? null }));
    },
  });

  // ---------- meal buttons ----------

  function mealKeyboard(u: User, meal: Meal) {
    const t = texts(u.lang);
    const kb = new InlineKeyboard().text(t.btnEdit, `meal:edit:${meal.id}`).text(t.btnDelete, `meal:del:${meal.id}`);
    kb.row().text(texts(u.lang).editor.per100, `meal:view:${meal.id}:1`);
    if (meal.items.length > 1) kb.row().text(t.btnSaveDish, `rc:${meal.id}`);
    return kb;
  }

  /** Card text plus today's progress. */
  async function mealReply(u: User, kind: CardKind, meal: Meal, per100 = false) {
    const time = localTime(new Date(meal.created_at), u.tz);
    let text = mealCard(u.lang, kind, meal.items, meal.total, time, per100);
    const progress = meal.day === dayKey(now(), u.tz) ? { eaten: await eatenOn(u, meal.day), ...rangeOf(u) } : undefined;
    if (progress) text += `\n\n${progressLine(u.lang, progress.eaten, progress)}`;
    return { text, keyboard: mealKeyboard(u, meal), progress };
  }

  /** Database picks teach the shared cache; own products only remember when they were last used. */
  async function learn(items: MealItem[]) {
    for (const i of items) {
      if (i.match === "db" && i.food_id) await aliases.put(aliasKey(i.name_en, i.state), i.food_id);
      if (i.product_id) await s.touchProduct(i.product_id, now().getTime());
    }
  }

  /** A fix waits for its message only a while: a meal typed an hour later is a new meal, not part of the old one. */
  function fixStillWaits(u: User) {
    return u.pending_edit_meal != null && u.pending_edit_at != null && now().getTime() - u.pending_edit_at <= FIX_MINUTES * 60_000;
  }

  async function ownMeal(u: User, id: number) {
    const meal = await s.getMeal(id);
    return meal && meal.user_id === u.id ? meal : null;
  }

  bot.callbackQuery(/^meal:del:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (!meal) return;
    await s.deleteMeal(meal.id);
    const names = esc(meal.items.map((i) => i.label).join(", "));
    const progress = progressLine(u.lang, await eatenOn(u, dayKey(now(), u.tz)), rangeOf(u));
    await ctx.editMessageText(`<s>${names}</s> — ${texts(u.lang).deleted}\n\n${progress}`, HTML);
  });

  /** 🏷 buttons: one per product, for its own values or piece weight. `tail` keeps where the card was opened. */
  function valuesButtons(u: User, meal: Meal, tail = "") {
    const kb = new InlineKeyboard();
    meal.items.forEach((i, idx) => kb.text(texts(u.lang).btnItemValues(i.label), `mi:${meal.id}:${idx}${tail}`).row());
    return kb;
  }

  /** "Изменить": 🏷 per product, and weights or foods in words; from /today every button keeps the way back. */
  function editMenu(u: User, meal: Meal, day?: string) {
    const t = texts(u.lang);
    const tail = day ? `:${day}` : "";
    return valuesButtons(u, meal, tail)
      .text(t.fixByText, `meal:fix:${meal.id}${tail}`).row()
      .text(t.back, day ? `dv:${meal.id}:${day}` : `meal:back:${meal.id}`);
  }

  bot.callbackQuery(/^meal:edit:(\d+)$/, async (ctx) => {
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (!meal) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery({ text: texts(u.lang).pickItem });
    await ctx.editMessageReplyMarkup({ reply_markup: editMenu(u, meal) });
  });

  bot.callbackQuery(/^meal:back:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const meal = await ownMeal(ctx.user, Number(ctx.match[1]));
    if (meal) await ctx.editMessageReplyMarkup({ reply_markup: mealKeyboard(ctx.user, meal) });
  });

  // `:day` at the end of a callback means the card was opened from /today: its buttons lead back to that day.
  bot.callbackQuery(new RegExp(`^meal:fix:(\\d+)(?::(${DAY}))?$`), async (ctx) => {
    await ctx.answerCallbackQuery();
    const meal = await ownMeal(ctx.user, Number(ctx.match[1]));
    if (!meal) return;
    await s.updateUser(ctx.user.id, { pending_edit_meal: meal.id, pending_edit_at: now().getTime(), pending_input: null });
    await ctx.editMessageReplyMarkup({ reply_markup: cardKeyboard(ctx.user, meal, ctx.match[2]) });
    const t = texts(ctx.user.lang);
    await ctx.reply(t.editHint, { ...HTML, reply_markup: new InlineKeyboard().text(t.btnFixCancel, `fixno:${meal.id}`) });
  });

  /** «Отмена» under the fix hint: the next message is a new entry again. */
  bot.callbackQuery(/^fixno:(\d+)$/, async (ctx) => {
    const u = ctx.user;
    const t = texts(u.lang);
    if (u.pending_edit_meal !== Number(ctx.match[1]) || !fixStillWaits(u)) {
      // already used, expired or replaced by another fix: nothing to cancel
      await ctx.answerCallbackQuery({ text: t.fixGone });
      return ctx.editMessageReplyMarkup({ reply_markup: undefined });
    }
    await ctx.answerCallbackQuery();
    await s.updateUser(u.id, { pending_edit_meal: null });
    await ctx.editMessageText(t.fixCancelled, HTML);
  });

  /** A product of the meal picked: the next message gives its label values or piece/pack weight. */
  bot.callbackQuery(new RegExp(`^mi:(\\d+):(\\d+)(?::(${DAY}|x))?$`), async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    const index = Number(ctx.match[2]);
    if (!meal || !meal.items[index]) return;
    await s.updateUser(u.id, { pending_input: { kind: "product_info", meal_id: meal.id, index }, pending_edit_meal: null });
    await ctx.editMessageReplyMarkup({ reply_markup: cardKeyboard(u, meal, ctx.match[3]) });
    await ctx.reply(texts(u.lang).askProductInfo(esc(meal.items[index].label)), HTML);
  });

  // ---------- day screen: /today with a button per meal ----------
  // A meal opens in the same message, so editing a forgotten entry never needs scrolling the chat.

  /** Totals, the meal list and a button per meal; a day passed back from a button can be an older one. */
  async function dayScreen(u: User, day: string) {
    const meals = (await s.mealsOfDay(u.id, day)).map((m) => ({ ...m, time: localTime(new Date(m.created_at), u.tz) }));
    const text = todayView(u.lang, day, meals, dailyNorm(u.profile!), rangeOf(u), (await weekOf(u, day)).week);
    const keyboard = new InlineKeyboard();
    for (const m of meals) keyboard.text(mealButton(u.lang, m), `dv:${m.id}:${day}`).row();
    return { text, keyboard };
  }

  function dayMealKeyboard(u: User, meal: Meal, day: string) {
    const t = texts(u.lang);
    return new InlineKeyboard()
      .text(t.btnEdit, `dv:e:${meal.id}:${day}`).text(t.btnDelete, `dv:d:${meal.id}:${day}`)
      .row().text(t.editor.per100, `meal:view:${meal.id}:1:${day}`)
      .row().text(t.toDay, `dv:day:${day}`);
  }

  /**
   * The keyboard a message goes back to after a pick: the usual card's, the day screen's when opened from /today,
   * or none ("x") for the hint that only lists 🏷 buttons.
   */
  const cardKeyboard = (u: User, meal: Meal, day?: string) =>
    day === "x" ? new InlineKeyboard() : day ? dayMealKeyboard(u, meal, day) : mealKeyboard(u, meal);

  async function showDay(ctx: Ctx, day: string) {
    if (!ctx.user.profile) return; // the day screen needs a norm; /today never shows it without one
    const screen = await dayScreen(ctx.user, day);
    await ctx.editMessageText(screen.text, { ...HTML, reply_markup: screen.keyboard });
  }

  bot.callbackQuery(new RegExp(`^dv:(\\d+):(${DAY})$`), async (ctx) => {
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (!meal) {
      await ctx.answerCallbackQuery({ text: texts(u.lang).alreadyDeleted });
      return showDay(ctx, ctx.match[2]);
    }
    await ctx.answerCallbackQuery();
    if (await editor.showMeal(ctx, meal, "logged", { day: ctx.match[2] })) return;
    const text = mealCard(u.lang, "logged", meal.items, meal.total, localTime(new Date(meal.created_at), u.tz));
    await sendCard(ctx, text, dayMealKeyboard(u, meal, ctx.match[2]), true);
  });

  bot.callbackQuery(new RegExp(`^dv:day:(${DAY})$`), async (ctx) => {
    await ctx.answerCallbackQuery();
    await showDay(ctx, ctx.match[1]);
  });

  /** No confirmation: it is already the second tap, and the day comes back right away without the entry. */
  bot.callbackQuery(new RegExp(`^dv:d:(\\d+):(${DAY})$`), async (ctx) => {
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (meal) await s.deleteMeal(meal.id);
    await ctx.answerCallbackQuery({ text: meal ? texts(u.lang).deleted : texts(u.lang).alreadyDeleted });
    await showDay(ctx, ctx.match[2]);
  });

  /** Same as «Изменить» on a card, with every button keeping the way back to the day. */
  bot.callbackQuery(new RegExp(`^dv:e:(\\d+):(${DAY})$`), async (ctx) => {
    const u = ctx.user;
    const t = texts(u.lang);
    const day = ctx.match[2];
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (!meal) {
      await ctx.answerCallbackQuery({ text: t.alreadyDeleted });
      return showDay(ctx, day);
    }
    await ctx.answerCallbackQuery({ text: t.pickItem });
    await ctx.editMessageReplyMarkup({ reply_markup: editMenu(u, meal, day) });
  });

  bot.callbackQuery(/^draft:log:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const draft = await s.takeDraft(Number(ctx.match[1]), u.id);
    if (!draft) return ctx.reply(texts(u.lang).draftGone);
    const t = now();
    const meal = await s.addMeal(u.id, dayKey(t, u.tz), t.getTime(), draft.text, draft.items);
    await learn(meal.items);
    if (await editor.showMeal(ctx, meal)) return;
    const r = await mealReply(u, "logged", meal);
    await ctx.editMessageText(r.text, { ...HTML, reply_markup: r.keyboard });
  });

  // ---------- own products ----------

  interface ProductDraft {
    name: string;
    name_en: string;
    per100: Product["per100"];
    base_per100: Product["base_per100"];
    state: Product["state"];
    units: Product["units"];
    estimated: boolean;
    meal_id: number;
    index: number;
  }

  /** Model calls count against the same daily and per-minute limits as food messages. */
  async function overLimit(ctx: Ctx, at: Date): Promise<boolean> {
    const u = ctx.user;
    const t = texts(u.lang);
    const day = dayKey(at, u.tz);
    if ((await s.messagesToday(u.id, day)) >= cfg.limits.perDay) {
      await answerProblem(ctx, "limit", t.limitDay(cfg.limits.perDay), {});
      return true;
    }
    if ((await s.callsSince(u.id, at.getTime() - 60_000)) >= cfg.limits.perMinute) {
      await answerProblem(ctx, "limit", t.limitMinute, {});
      return true;
    }
    return false;
  }

  /**
   * Label values or a unit weight for one product of a meal: applied to this entry right away, then
   * "Запомнить как мой" saves them as an own product and "Только сейчас" leaves it at this entry.
   */
  /**
   * Label values for one item of a meal: after its 🏷 button ("edited"), or typed right with the food ("logged").
   * In the "logged" case nothing is said on failure (false): the caller shows the entry counted by the database.
   */
  async function applyProductInfo(ctx: Ctx, mealId: number, index: number, text: string | ProductInfo, kind: CardKind = "edited"): Promise<boolean> {
    const u = ctx.user;
    const t = texts(u.lang);
    const fail = async (message: string) => {
      await problem(ctx, "label_unread");
      if (kind === "edited") await ctx.reply(message, HTML);
      return false;
    };
    const meal = await ownMeal(u, mealId);
    const item = meal?.items[index];
    if (!meal || !item) return fail(t.nothingToEdit);
    const at = now();
    // a food message with values was already let through the limits as one message
    if (kind === "edited" && (await overLimit(ctx, at))) return false;

    let info: ProductInfo;
    if (typeof text !== "string") info = text; // already known, e.g. a piece weight confirmed with a button
    else {
      try {
        const r = await parseProductInfo(cfg.llm, text, item.label, item.count ? item.unit : null);
        await s.recordCall(u.id, dayKey(at, u.tz), at.getTime(), r.usage.cost);
        info = r.info;
      } catch (e) {
        console.error("product info failed", e);
        await s.recordCall(u.id, dayKey(at, u.tz), at.getTime(), 0);
        return fail(t.failed);
      }
    }
    if (info.basis === null && !info.unit) return fail(t.noProductInfo);
    // the model is told the entry's unit; this only backs it up when it still says «шт» about «4 ломтика»
    if (info.unit && item.count) info = { ...info, unit: unitForEntry(info.unit, item.unit ?? null) };

    // the entry's current values fill in whatever the label does not say; values "per piece" use this entry's piece weight
    const pieceWeight = item.count ? item.grams / item.count : !item.grams_estimated ? item.grams : (info.typical_unit_grams ?? null);
    const prod = infoToProduct(info, item.per100, pieceWeight);
    const next: MealItem = { ...item, alternatives: item.alternatives };
    if (prod.per100) {
      let per100 = prod.per100;
      let approx = prod.estimated;
      if (needsCookedConversion(prod.state, item.state)) {
        const f = await cookedRatio(foods, item.name_en, prod.state);
        if (f) per100 = applyFactor(per100, f);
        approx = true;
      }
      // typed for this entry; it becomes "personal" only if the user saves it
      Object.assign(next, { per100, match: "manual", approx: approx || undefined });
    }
    if (prod.units.length && item.count && item.unit) {
      const grams = gramsFor(item.count, item.unit, prod.units);
      if (grams !== null) {
        const unit = findUnit(item.unit, prod.units);
        Object.assign(next, { grams, grams_estimated: false, unit_grams_known: unit ? unit.grams !== null : true });
      }
    }
    const updated = await s.updateMealItems(meal.id, meal.items.map((x, i) => (i === index ? next : x)));

    const draft: ProductDraft = {
      name: info.name ?? item.label,
      name_en: info.name_en ?? item.name_en,
      per100: prod.per100,
      base_per100: item.match === "db" || item.match === "cache" ? item.per100 : null,
      state: prod.state,
      units: prod.units,
      estimated: prod.estimated,
      meal_id: meal.id,
      index,
    };
    if (await editor.showMeal(ctx, updated, kind === "logged" ? "logged" : "edited", {
      pendingProduct: { kind: "food", name: draft.name, name_en: draft.name_en, per100: draft.per100,
        base_per100: draft.base_per100, state: draft.state, units: draft.units, recipe: null, total_grams: null, estimated: draft.estimated },
      path: String(index), note: prod.mismatch ? t.mismatch : undefined,
    })) {
      await s.updateUser(u.id, { recent_info: { meal_id: meal.id, index, at: at.getTime() } });
      return true;
    }
    const draftId = await s.addProductDraft(u.id, at.getTime(), draft);
    const card = await mealReply(u, kind, updated);
    const kb = new InlineKeyboard().text(t.btnRemember, `pd:save:${draftId}`).row().text(t.btnOnlyNow, `pd:skip:${draftId}:${meal.id}`);
    const reply = [card.text, prod.mismatch ? t.mismatch : null, `<b>${t.saveQuestion(esc(draft.name))}</b>`].filter(Boolean).join("\n\n");
    await sendCard(ctx, reply, kb);
    await s.updateUser(u.id, { recent_info: { meal_id: meal.id, index, at: at.getTime() } });
    return true;
  }

  /**
   * «Один тост 23 грамма» right after 🏷 for «Хлеб тостовый» is most likely that bread's slice weight, not a new meal
   * (it was logged as one, and deleted). Code only notices the shape — one piece of the same food with a written
   * weight, within a few minutes — and asks; the user decides with a button.
   */
  async function pieceWeightFor(u: User, r: Awaited<ReturnType<typeof recognize>>) {
    const recent = u.recent_info;
    if (!recent || now().getTime() - recent.at > FIX_MINUTES * 60_000) return null;
    if (r.intent !== "log" || r.items.length !== 1) return null;
    const x = r.items[0].parsed;
    if (x.count !== 1 || x.grams_estimated) return null;
    const meal = await ownMeal(u, recent.meal_id);
    const item = meal?.items[recent.index];
    if (!meal || !item) return null;
    const same = sharesWord(x.name_en, item.name_en) || sharesWord(`${x.label} ${x.original}`, `${item.label} ${item.parsed_label ?? ""}`);
    return same ? { meal, index: recent.index, item, grams: x.grams } : null;
  }

  bot.callbackQuery(/^pw:(\d+):(\d+):(\d+(?:\.\d+)?)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const meal = await ownMeal(ctx.user, Number(ctx.match[1]));
    const index = Number(ctx.match[2]);
    const item = meal?.items[index];
    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    if (!meal || !item) return ctx.reply(texts(ctx.user.lang).nothingToEdit);
    // the same path as «1 шт = 23 г» typed after 🏷, without asking the model what the user already confirmed
    const unit = { key: item.count && item.unit ? item.unit : "piece" as const, grams: Number(ctx.match[3]) };
    const info: ProductInfo = { name: null, name_en: null, basis: null, kcal: null, protein: null, fat: null, carbs: null, unit, state: null };
    await applyProductInfo(ctx, meal.id, index, info);
  });

  bot.callbackQuery(/^pd:save:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const t = texts(u.lang);
    const d = await s.takeProductDraft<ProductDraft>(Number(ctx.match[1]), u.id);
    if (!d) return;
    const saved = await s.saveProduct(u.id, {
      kind: "food", name: d.name, name_en: d.name_en, per100: d.per100, base_per100: d.base_per100, state: d.state, units: d.units,
      recipe: null, total_grams: null, estimated: d.estimated,
    }, now().getTime());
    const { product } = saved;
    // the entry now points at the saved product, so "🔄" and history know where it came from
    const meal = await ownMeal(u, d.meal_id);
    if (meal?.items[d.index]) {
      const items = meal.items.map((x, i) => (i === d.index ? { ...x, product_id: product.id, label: product.name, match: "personal" as const } : x));
      const m = await s.updateMealItems(meal.id, items);
      const card = await mealReply(u, "edited", m);
      await sendCard(ctx, card.text, card.keyboard, true);
    } else {
      await ctx.editMessageReplyMarkup();
    }
    await ctx.reply(savedMessage(u, saved), HTML);
  });

  bot.callbackQuery(/^pd:skip:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await s.takeProductDraft(Number(ctx.match[1]), ctx.user.id);
    const meal = await ownMeal(ctx.user, Number(ctx.match[2]));
    await ctx.editMessageReplyMarkup(meal ? { reply_markup: mealKeyboard(ctx.user, meal) } : undefined);
  });

  /** "Сохранил", "Обновил" (same name) or "Заменил" (the same food under another name — one saved product per food). */
  function savedMessage(u: User, r: { product: Product; updated: boolean; replaced: string | null }) {
    const t = texts(u.lang);
    const details = esc(productDetails(u.lang, r.product));
    if (r.replaced) return t.replacedProduct(esc(r.replaced), esc(r.product.name), details);
    return (r.updated ? t.updatedProduct : t.remembered)(esc(r.product.name), details);
  }

  /** "запомни: творог 5% — 120 ккал Б 18…" without a meal: values the label lacks come from the closest generic food. */
  async function saveProductFromText(ctx: Ctx, productName: string | null, nameEnHint: string | null, text: string, at: Date) {
    const u = ctx.user;
    const t = texts(u.lang);
    const r = await parseProductInfo(cfg.llm, text);
    await s.recordCall(u.id, dayKey(at, u.tz), at.getTime(), r.usage.cost);
    const info = r.info;
    const name = productName ?? info.name;
    if (!name || (info.basis === null && !info.unit)) return answerProblem(ctx, "label_unread", t.noProductInfo);
    const nameEn = info.name_en ?? nameEnHint ?? name;
    const base = (await foods.search(nameEn, 1))[0] ?? null;
    const basePer100 = base ? { kcal: base.kcal, protein: base.protein, fat: base.fat, carbs: base.carbs, fiber: base.fiber } : null;
    const prod = infoToProduct(info, basePer100, info.typical_unit_grams ?? null);
    const saved = await s.saveProduct(u.id, {
      kind: "food", name, name_en: nameEn, per100: prod.per100, base_per100: basePer100, state: prod.state, units: prod.units,
      recipe: null, total_grams: null, estimated: prod.estimated,
    }, at.getTime());
    const msg = savedMessage(u, saved);
    return ctx.reply(prod.mismatch ? `${msg}\n\n${t.mismatch}` : msg, HTML);
  }

  /**
   * A dish: per 100 g over the whole dish. One serving is the whole dish, or 1/servings of it for a recipe that makes
   * several — then a piece is the same as a serving ("синнабон, 2 шт"), and its kcal are exact even if nobody weighs it.
   * askLog: right after a pasted recipe, offer to log some servings now.
   */
  async function saveDish(
    ctx: Ctx, name: string, parts: Ingredient[], cookedGrams: number | null, approx: boolean, servings = 1, askLog = false,
  ) {
    const u = ctx.user;
    const t = texts(u.lang);
    const { per100, totalGrams } = recipeNutrition(parts, cookedGrams);
    const portion = Math.round(totalGrams / servings);
    const units: Product["units"] = servings > 1 ? [{ key: "serving", grams: portion }, { key: "piece", grams: portion }] : [{ key: "serving", grams: totalGrams }];
    const { product } = await s.saveProduct(u.id, {
      kind: "recipe", name, name_en: name, per100, base_per100: null, state: "as_is", units,
      recipe: parts, total_grams: totalGrams, estimated: approx,
    }, now().getTime());
    const serving = rounded(scale(per100, portion));
    const kcal = num(u.lang, Math.round(serving.kcal));
    const text = servings > 1
      ? t.dishSavedPortions(esc(product.name), servings, num(u.lang, portion), kcal, macrosLine(u.lang, serving))
      : t.dishSaved(esc(product.name), num(u.lang, totalGrams), kcal, macrosLine(u.lang, serving));
    if (!askLog) return ctx.reply(text, HTML);
    const kb = new InlineKeyboard();
    for (const n of [1, 2, 3].filter((x) => x <= servings)) kb.text(String(n), `rl:${product.id}:${n}`);
    if (servings > 3) kb.text(t.btnLogAll(servings), `rl:${product.id}:${servings}`);
    kb.row().text(t.btnDontLog, `rl:${product.id}:0`);
    return ctx.reply(`${text}\n\n${t.askLogNow}`, { ...HTML, reply_markup: kb });
  }

  // ---------- pasted recipes ----------

  interface RecipeDraft {
    name: string | null;
    items: MealItem[];
    total: number | null;
    servings: number | null;
  }

  function servingsKeyboard(u: User, draftId: number, fromRecipe: number | null) {
    const t = texts(u.lang);
    const kb = new InlineKeyboard();
    if (fromRecipe) kb.text(t.servingsFromRecipe(fromRecipe), `rs:${draftId}:${fromRecipe}`).row();
    for (const n of [1, 2, 3, 4]) kb.text(String(n), `rs:${draftId}:${n}`);
    kb.row();
    for (const n of [6, 8, 10, 12]) kb.text(String(n), `rs:${draftId}:${n}`);
    return kb;
  }

  /** "12", "12 шт", "6 порций" → the number; anything else is not an answer to "сколько получилось?". */
  const servingsIn = (text: string) => {
    const m = text.match(/^\s*(\d{1,3})\s*(шт|штук[а-я]*|порц[а-я]*|pcs|pieces?|servings?)?\.?\s*$/i);
    const n = m ? Number(m[1]) : 0;
    return n >= 1 && n <= 100 ? n : null;
  };

  async function chooseServings(ctx: Ctx, draftId: number, servings: number) {
    const u = ctx.user;
    const d = await s.takeProductDraft<RecipeDraft>(draftId, u.id);
    if (!d) return ctx.reply(texts(u.lang).draftGone);
    if (!d.name) {
      const id = await s.addProductDraft(u.id, now().getTime(), { ...d, servings });
      await s.updateUser(u.id, { pending_input: { kind: "recipe_name", meal_id: null, draft_id: id } });
      return ctx.reply(texts(u.lang).askDishName, HTML);
    }
    return saveDish(ctx, d.name, partsOf(d.items), d.total, anyApprox(d.items), servings, true);
  }

  bot.callbackQuery(/^rs:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await s.updateUser(ctx.user.id, { pending_input: null });
    await ctx.editMessageReplyMarkup();
    await chooseServings(ctx, Number(ctx.match[1]), Number(ctx.match[2]));
  });

  /** Log n servings of a just saved dish (0: don't log). */
  bot.callbackQuery(/^rl:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup();
    const u = ctx.user;
    const count = Number(ctx.match[2]);
    const p = await s.getProduct(Number(ctx.match[1]));
    if (!count || !p || p.user_id !== u.id || !p.per100) return;
    const portion = p.units.find((x) => x.key === "serving")?.grams ?? p.total_grams ?? 0;
    const item: MealItem = {
      label: p.name, parsed_label: p.name, name_en: p.name_en, state: "unknown", food_id: `my:${p.id}`, food_name: p.name,
      match: "personal", grams: portion * count, grams_estimated: false, per100: p.per100, count, unit: "serving",
      unit_grams_known: true, product_id: p.id, ...(p.estimated ? { approx: true } : {}),
    };
    const at = now();
    const meal = await s.addMeal(u.id, dayKey(at, u.tz), at.getTime(), `${p.name} × ${count}`, [item]);
    await s.touchProduct(p.id, at.getTime());
    if (await editor.showMeal(ctx, meal)) return;
    const card = await mealReply(u, "logged", meal);
    await sendCard(ctx, card.text, card.keyboard);
  });

  const partsOf = (items: MealItem[]): Ingredient[] => items.map((i) => ({ ...i }));
  const anyApprox = (items: MealItem[]) => items.some((i) => i.approx || i.match === "estimate" || i.match === "none");

  bot.callbackQuery(/^rc:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const meal = await ownMeal(ctx.user, Number(ctx.match[1]));
    if (!meal) return;
    await askDishName(ctx, meal);
  });

  async function askDishName(ctx: Ctx, meal: Meal) {
    await s.updateUser(ctx.user.id, { pending_input: { kind: "recipe_name", meal_id: meal.id, draft_id: null }, pending_edit_meal: null });
    await ctx.reply(texts(ctx.user.lang).askDishName, HTML);
  }

  async function answerDishName(ctx: Ctx, pend: { meal_id: number | null; draft_id: number | null }, text: string) {
    const u = ctx.user;
    const name = text.replace(/\s+/g, " ").trim().slice(0, 60);
    if (pend.meal_id !== null) {
      const meal = await ownMeal(u, pend.meal_id);
      if (!meal) return ctx.reply(texts(u.lang).nothingToEdit);
      return saveDish(ctx, name, partsOf(meal.items), null, anyApprox(meal.items));
    }
    const d = pend.draft_id !== null
      ? await s.takeProductDraft<{ items: MealItem[]; total: number | null; servings?: number | null }>(pend.draft_id, u.id)
      : null;
    if (!d) return ctx.reply(texts(u.lang).draftGone);
    // a pasted recipe without a title comes here after "сколько порций?" and then offers to log some
    const fromRecipe = typeof d.servings === "number";
    return saveDish(ctx, name, partsOf(d.items), d.total, anyApprox(d.items), d.servings ?? 1, fromRecipe);
  }

  // ---------- /products ----------

  function productsMessage(u: User, products: Product[]) {
    const kb = new InlineKeyboard();
    for (const p of products) kb.text(`🗑 ${p.name}`, `pr:del:${p.id}`).row();
    return { text: productsView(u.lang, products), keyboard: kb };
  }

  bot.command("products", async (ctx) => {
    const m = productsMessage(ctx.user, await s.products(ctx.user.id));
    await ctx.reply(m.text, { ...HTML, reply_markup: m.keyboard });
  });

  bot.callbackQuery(/^pr:del:(\d+)$/, async (ctx) => {
    const u = ctx.user;
    const p = await s.getProduct(Number(ctx.match[1]));
    if (!p || p.user_id !== u.id) return ctx.answerCallbackQuery();
    await s.deleteProduct(p.id, u.id);
    await ctx.answerCallbackQuery({ text: texts(u.lang).deletedProduct(p.name) });
    const m = productsMessage(u, await s.products(u.id));
    await ctx.editMessageText(m.text, { ...HTML, reply_markup: m.keyboard });
  });

  // ---------- 🔄 another option ----------

  /** Several items could switch source: pick which one. */
  bot.callbackQuery(/^alt:(\d+)$/, async (ctx) => {
    const u = ctx.user;
    const t = texts(u.lang);
    const meal = await ownMeal(u, Number(ctx.match[1]));
    if (!meal) return ctx.answerCallbackQuery();
    await ctx.answerCallbackQuery({ text: t.pickItem });
    const kb = new InlineKeyboard();
    meal.items.forEach((i, idx) => {
      const choice = i.alternatives?.findIndex((a) => a.product_id);
      if (choice !== undefined && choice >= 0) kb.text(`${i.label}: ${t.btnByMine.toLowerCase()}`, `alt:s:${meal.id}:${idx}:${choice}`).row();
    });
    await ctx.editMessageReplyMarkup({ reply_markup: kb.text(t.back, `meal:back:${meal.id}`) });
  });

  /** Switch an item to another match; the current one becomes an option, so the choice can be undone. */
  bot.callbackQuery(/^alt:s:(\d+):(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const u = ctx.user;
    const meal = await ownMeal(u, Number(ctx.match[1]));
    const index = Number(ctx.match[2]);
    const item = meal?.items[index];
    const choice = item?.alternatives?.[Number(ctx.match[3])];
    if (!meal || !item || !choice || item.components) return;
    const current: Alternative = {
      ref: item.product_id ? `my:${item.product_id}` : (item.food_id ?? "estimate"),
      label: item.product_id ? item.label : (item.food_name ?? item.label),
      per100: item.per100,
      ...(item.product_id ? { product_id: item.product_id } : {}),
    };
    const counted = item.count && item.unit && choice.units ? gramsFor(item.count, item.unit, choice.units) : null;
    const next: MealItem = {
      ...item,
      label: choice.product_id ? choice.label : (item.parsed_label ?? item.label),
      food_id: choice.ref,
      food_name: choice.label,
      match: choice.product_id ? "personal" : "db",
      per100: choice.per100,
      product_id: choice.product_id ?? null,
      approx: undefined,
      ...(counted !== null ? { grams: counted, grams_estimated: false } : {}),
      alternatives: [...(item.alternatives ?? []).filter((a) => a !== choice), current],
    };
    if (choice.product_id) await s.touchProduct(choice.product_id, now().getTime());
    const updated = await s.updateMealItems(meal.id, meal.items.map((x, i) => (i === index ? next : x)));
    if (await editor.showMeal(ctx, updated, "edited")) return;
    const card = await mealReply(u, "edited", updated);
    await sendCard(ctx, card.text, card.keyboard, true);
  });

  // ---------- free text ----------

  bot.on("message:text", async (ctx) => {
    const u = ctx.user;
    const t = texts(u.lang);
    const text = ctx.message.text.trim();

    if (u.onboarding) {
      const r = onboarding.answerText(u.lang, u.onboarding, text, now());
      if ("error" in r) return ctx.reply(r.error, HTML);
      if (r.next.edit) {
        const step = onboarding.nextStep(r.next);
        if (step) {
          const ob = { ...r.next, step };
          await s.updateUser(u.id, { onboarding: ob });
          const q = editQuestion(u, ob);
          return ctx.reply(q.text, { ...HTML, reply_markup: q.keyboard });
        }
        await saveEdit(u, r.next);
        const m = profileMessage(u);
        return ctx.reply(m.text, { ...HTML, reply_markup: m.keyboard });
      }
      return advance(ctx, r.next);
    }
    if (u.pending_input && !text.startsWith("/")) {
      const pend = u.pending_input;
      if (pend.kind === "editor") return;
      await s.updateUser(u.id, { pending_input: null });
      await track(u.id, "msg", `pending:${pend.kind}`);
      if (pend.kind === "product_info") return applyProductInfo(ctx, pend.meal_id, pend.index, text);
      if (pend.kind === "recipe_name") return answerDishName(ctx, pend, text);
      const n = servingsIn(text);
      if (n) return chooseServings(ctx, pend.draft_id, n);
      // not a number: the user moved on, so the recipe question is dropped and the text handled as usual
    }
    if (text.startsWith("/")) return ctx.reply(t.help, HTML);
    if (!u.profile) return ctx.reply(t.needProfile);

    const at = now();
    const day = dayKey(at, u.tz);
    if ((await s.messagesToday(u.id, day)) >= cfg.limits.perDay) return answerProblem(ctx, "limit", t.limitDay(cfg.limits.perDay), {});
    if ((await s.callsSince(u.id, at.getTime() - 60_000)) >= cfg.limits.perMinute) return answerProblem(ctx, "limit", t.limitMinute, {});

    const editTarget = fixStillWaits(u) ? u.pending_edit_meal : null;
    if (u.pending_edit_meal) await s.updateUser(u.id, { pending_edit_meal: null });
    // the parser is told which entry is being fixed: from the text alone a meal typed again looks like a new one
    const fixingMeal = editTarget ? await ownMeal(u, editTarget) : null;
    const fixing = fixingMeal?.items.map((i) => `${i.label} · ${Math.round(i.grams)} g`);

    let r;
    try {
      r = await recognize(text, { llm: cfg.llm, foods, aliases, personal: personalSource(s, u.id), labelLang: u.lang, fixing });
    } catch (e) {
      console.error("recognize failed", e);
      await s.recordCall(u.id, day, at.getTime(), 0);
      return answerProblem(ctx, "failed", isConnectionError(e) ? t.connectionFailed : t.failed, {});
    }
    await s.recordCall(u.id, day, at.getTime(), r.usage.reduce((a, x) => a + x.cost, 0));
    const items = r.items.map(toMealItem);
    await track(u.id, "msg", r.intent);

    // a piece weight for the product just given values is asked about, not logged as food
    const piece = editTarget ? null : await pieceWeightFor(u, r);
    if (u.recent_info) await s.updateUser(u.id, { recent_info: null });
    if (piece) {
      const draftId = await s.addDraft(u.id, at.getTime(), text, items);
      const unit = piece.item.count && piece.item.unit ? piece.item.unit : "piece";
      const kb = new InlineKeyboard()
        .text(t.btnPieceYes, `pw:${piece.meal.id}:${piece.index}:${piece.grams}`).row()
        .text(t.btnPieceNo, `draft:log:${draftId}`);
      return ctx.reply(t.pieceWeightAsk(esc(piece.item.label), unit, num(u.lang, piece.grams)), { ...HTML, reply_markup: kb });
    }

    // After «Изменить вес или продукты» a message that is no edit is most likely a food's own values typed in
    // the wrong place (free text, so the model judges, not a pattern): say what this mode does and offer 🏷.
    if (editTarget && (r.intent === "other" || r.intent === "save_product")) {
      const meal = await ownMeal(u, editTarget);
      if (meal) return answerProblem(ctx, "values_hint", t.valuesSeparately, { ...HTML, reply_markup: valuesButtons(u, meal, ":x") });
    }

    switch (r.intent) {
      case "log": {
        if (!items.length) return answerProblem(ctx, "not_understood", t.other);
        if (!fixingMeal) await mealUi.offer(ctx);
        // the meal typed again after «Изменить вес или продукты» fixes that entry, it is not eaten twice
        const merged = fixingMeal ? mergeRetyped(fixingMeal.items, items) : null;
        const meal = fixingMeal && merged
          ? await s.updateMealItems(fixingMeal.id, merged.items)
          : await s.addMeal(u.id, day, at.getTime(), text, items);
        const kind: CardKind = fixingMeal ? "edited" : "logged";
        await learn(items);
        // label values typed with the food count right away, and the bot asks to save them as after its 🏷 button
        let shown = false;
        for (const [i, x] of r.items.entries()) {
          if (x.parsed.label_text) shown = (await applyProductInfo(ctx, meal.id, merged?.positions[i] ?? i, x.parsed.label_text, kind)) || shown;
        }
        if (shown) return;
        if (await editor.showMeal(ctx, meal, kind)) return;
        const card = await mealReply(u, kind, meal);
        return sendCard(ctx, card.text, card.keyboard);
      }
      case "info": {
        if (!items.length) return answerProblem(ctx, "not_understood", t.other);
        await mealUi.offer(ctx);
        const draftId = await s.addDraft(u.id, at.getTime(), text, items);
        return sendCard(ctx, mealCard(u.lang, "info", items, r.total), new InlineKeyboard().text(t.btnLog, `draft:log:${draftId}`));
      }
      case "edit_last": {
        const meal = editTarget ? await s.getMeal(editTarget) : await s.lastMeal(u.id);
        if (!meal || meal.user_id !== u.id) return answerProblem(ctx, "nothing_to_edit", t.nothingToEdit, {});
        const res = applyEdits(meal.items, r.edits, items);
        // own values (for a food in the entry or one just added) are no edit: they go through the food's 🏷 button
        const values = r.edits.some((e) => e.action === "values") || r.items.some((x) => x.parsed.label_text);
        if (!res.applied && values) return answerProblem(ctx, "values_hint", t.valuesSeparately, { ...HTML, reply_markup: valuesButtons(u, meal, ":x") });
        if (!res.applied) return answerProblem(ctx, "edit_missed", t.editMissed(esc(res.missed.join(", ") || text)));
        // a cached mapping that the user had to replace may simply be wrong
        for (const old of res.removed) if (old.match === "cache") await s.forgetAlias(aliasKey(old.name_en, old.state));
        const updated = await s.updateMealItems(meal.id, res.items);
        await learn(res.items);
        const card = await mealReply(u, "edited", updated);
        if (res.missed.length) await problem(ctx, "edit_missed");
        const reply = res.missed.length ? `${card.text}\n\n${t.editMissed(esc(res.missed.join(", ")))}` : card.text;
        if (!await editor.showMeal(ctx, updated, "edited", { note: res.missed.length ? t.editMissed(res.missed.join(", ")) : undefined }))
          await sendCard(ctx, reply, card.keyboard);
        if (values) await answerProblem(ctx, "values_hint", t.valuesAfterEdit, { ...HTML, reply_markup: valuesButtons(u, updated, ":x") });
        return;
      }
      case "weight": {
        if (r.weightKg === null) return answerProblem(ctx, "not_understood", t.other);
        await s.setWeight(u.id, day, r.weightKg);
        const profile = { ...u.profile, weightKg: r.weightKg };
        await s.updateUser(u.id, { profile });
        return ctx.reply(t.weightSaved(num(u.lang, r.weightKg, 1), rangeText(u.lang, rangeOf({ ...u, profile }))));
      }
      case "save_product":
        try {
          return await saveProductFromText(ctx, r.productName, r.items[0]?.parsed.name_en ?? null, text, at);
        } catch (e) {
          console.error("save product failed", e);
          return answerProblem(ctx, "failed", t.failed, {});
        }
      case "save_recipe": {
        if (!items.length) return answerProblem(ctx, "not_understood", t.other);
        if (!r.productName) {
          const draftId = await s.addProductDraft(u.id, at.getTime(), { items, total: r.totalGrams });
          await s.updateUser(u.id, { pending_input: { kind: "recipe_name", meal_id: null, draft_id: draftId } });
          return ctx.reply(t.askDishName, HTML);
        }
        return saveDish(ctx, r.productName, partsOf(items), r.totalGrams, anyApprox(items));
      }
      case "recipe": {
        if (!items.length) return answerProblem(ctx, "not_understood", t.other);
        const draft: RecipeDraft = { name: r.productName, items, total: r.totalGrams, servings: r.servings };
        const draftId = await s.addProductDraft(u.id, at.getTime(), draft);
        await s.updateUser(u.id, { pending_input: { kind: "recipe_servings", draft_id: draftId } });
        const card = recipeCard(u.lang, r.productName, items, r.total, r.totalGrams);
        return ctx.reply(`${card}\n\n${t.askServings}`, { ...HTML, reply_markup: servingsKeyboard(u, draftId, r.servings) });
      }
      default:
        return answerProblem(ctx, "not_understood", t.other);
    }
  });

  bot.catch(async (err) => {
    console.error("bot error", err.error);
    const from = err.ctx.from;
    const what = err.ctx.message?.text ?? err.ctx.callbackQuery?.data ?? "";
    if (from) await track(from.id, "problem", "error", `${String(err.error).slice(0, 150)} | ${what}`);
  });

  return bot;
}

/** Command menu shown next to the input field, per language. */
export async function setCommands(bot: Bot<Ctx>) {
  for (const lang of ["ru", "en"] as const) {
    const c = texts(lang).commands;
    await bot.api.setMyCommands(
      [
        { command: "today", description: c.today },
        { command: "week", description: c.week },
        { command: "profile", description: c.profile },
        { command: "products", description: c.products },
        { command: "help", description: c.help },
      ],
      lang === "ru" ? { language_code: "ru" } : {},
    );
  }
}

