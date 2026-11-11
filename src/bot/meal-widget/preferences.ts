import { GrammyError, InlineKeyboard, type Bot } from "grammy";
import type { BotContext } from "../context";
import { texts } from "../i18n";
import type { MealUi, Store, User } from "../store";

export interface MealUiConfig { mode?: MealUi }

/** The flag makes cards available; only the user's explicit choice enables them. */
export function mealUiEnabled(user: User, cfg: MealUiConfig): boolean {
  return cfg.mode === "widget" && user.meal_ui === "widget";
}

export function createMealUiPreferences(cfg: MealUiConfig & { store: Store; now: () => Date }) {
  const mode = (user: User): MealUi => mealUiEnabled(user, cfg) ? "widget" : "text";
  const label = (user: User) => texts(user.lang).mealUi.modes[mode(user)];
  const picker = (user: User) => {
    const t = texts(user.lang).mealUi, current = mode(user), keyboard = new InlineKeyboard();
    for (const value of ["text", "widget"] as const) {
      if (value === "widget" && cfg.mode !== "widget") continue;
      keyboard.text(`${value === current ? "✓ " : ""}${t.modes[value]}`, `ui:profile:${value}`).row();
    }
    keyboard.text(texts(user.lang).back, "pf:cancel");
    return { text: t.settings + (cfg.mode === "widget" ? "" : `\n\n${t.unavailable}`), keyboard };
  };
  async function showPicker(ctx: BotContext) {
    const view = picker(ctx.user);
    try { await ctx.editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.keyboard }); }
    catch (error) {
      if (!(error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description))) throw error;
    }
  }
  return {
    profileLabel: (user: User) => texts(user.lang).mealUi.field(label(user)),
    install(bot: Bot<BotContext>) {
      bot.callbackQuery("pf:meal-ui", async ctx => {
        await ctx.answerCallbackQuery();
        if (!ctx.user.profile) return;
        await showPicker(ctx);
      });
      bot.callbackQuery(/^ui:(offer|profile):(text|widget)$/, async ctx => {
        await ctx.answerCallbackQuery();
        if (!ctx.user.profile) return;
        const selected = ctx.match[2] as MealUi, t = texts(ctx.user.lang).mealUi;
        if (selected === "widget" && cfg.mode !== "widget") {
          return ctx.editMessageText(t.unavailable, { reply_markup: new InlineKeyboard().text(t.openSettings, "pf:meal-ui") });
        }
        const patch = { meal_ui: selected, meal_ui_offer_at: ctx.user.meal_ui_offer_at ?? cfg.now().getTime() };
        await cfg.store.updateUser(ctx.user.id, patch);
        Object.assign(ctx.user, patch);
        if (ctx.match[1] === "profile") return showPicker(ctx);
        return ctx.editMessageText(t.selected(selected), {
          parse_mode: "HTML", reply_markup: new InlineKeyboard().text(t.openSettings, "pf:meal-ui"),
        });
      });
    },
    async offer(ctx: BotContext) {
      if (cfg.mode !== "widget" || ctx.user.meal_ui !== null || ctx.user.meal_ui_offer_at !== null) return;
      if (!await cfg.store.claimMealUiOffer(ctx.user.id, cfg.now().getTime())) return;
      // The invitation never blocks recognition, logs a second meal, or requires an answer.
      const t = texts(ctx.user.lang).mealUi;
      try {
        await ctx.reply(t.offer, { parse_mode: "HTML", reply_markup: new InlineKeyboard()
          .text(t.tryCards, "ui:offer:widget").row().text(t.keepText, "ui:offer:text") });
      } catch (error) {
        console.warn("Meal UI invitation unavailable", { errorType: error instanceof Error ? error.name : typeof error });
      }
    },
  };
}
