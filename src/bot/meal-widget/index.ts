import { GrammyError } from "grammy";
import { mealTotal, type Store, type User } from "../store";
import type { Session } from "../meal-editor-state";
import type { EditorPresentation } from "../meal-presentation";
import type { MealReply } from "../meal-editor-text";
import { texts } from "../i18n";
import { widgetApi, widgetQuery } from "./api";
import { numbers, widgetCaption, widgetCaptionText, widgetState } from "./state";
import { mealWidgetHtml } from "./template";
import { mealUiEnabled, type MealUiConfig } from "./preferences";

export interface MealWidgetConfig extends MealUiConfig { store: Store; mealReply: MealReply }

/** All presentation operations honor the global switch and the user's saved preference. */
export function createMealWidget(cfg: MealWidgetConfig): EditorPresentation {
  const enabled = (u: User) => mealUiEnabled(u, cfg);
  const emptyKeyboard = { inline_keyboard: [] };
  const saveSurface = async (id: number, user: number, s: Session) => {
    const latest = await cfg.store.getProductDraft<Session>(id, user);
    if (latest?.revision === s.revision) await cfg.store.claimProductDraft(id, user, JSON.stringify(latest), { ...latest, surface: s.surface });
  };
  const retire = async (ctx: Parameters<EditorPresentation["render"]>[0], id: number, s: Session) => {
    if (!s.surface?.retired) return;
    const text = texts(ctx.user.lang).widget.textOpened;
    const chat = { r: s.revision, i: [], t: numbers(mealTotal(s.items)), p: 0, n: 1, c: 0, b: 0, e: 0, v: false };
    const shared = { r: s.revision, h: text, c: "", s: null, k: "retired", a: [], f: [], g: [], v: ["", ""] };
    let synced = false;
    // Markup is immutable on old messages too. Their data and caption can still explain retirement.
    try { await widgetApi(ctx.api).editMessageWidgetData({ chat_id: s.surface.chat, message_id: s.surface.message,
      chat_data: JSON.stringify(chat), public_data: JSON.stringify(shared) }); synced = true; }
    catch { /* The server-side retirement still makes every old request inert. */ }
    try { await ctx.api.editMessageCaption(s.surface.chat, s.surface.message, { caption: text, reply_markup: emptyKeyboard }); synced = true; }
    catch { /* A missing or unsupported old widget must not prevent the text card. */ }
    if (synced) {
      s.surface.retirementSynced = true;
      try { await saveSurface(id, ctx.user.id, s); }
      catch { /* Retry notice synchronization later; the editor is already retired. */ }
    }
  };
  return {
    enabled,
    retire,
    async render(ctx, frame) {
      const { session: s, id, value } = frame;
      if (!enabled(ctx.user) || s.surface?.retired || !("meal" in s.target)) return;
      const meal = value && "items" in value ? value : s.deletedMeal;
      if (!meal) return;
      const summary = await cfg.mealReply(ctx.user, s.cardKind ?? "logged", meal, s.per100);
      const state = widgetState(ctx.user, { ...frame, value: meal }, summary.progress);
      const caption = widgetCaption(ctx.user, s);
      if (!state || caption === undefined) {
        if (s.surface) { s.surface.retired = true; await saveSurface(id, ctx.user.id, s); }
        return;
      }
      const api = widgetApi(ctx.api);
      let visibleCaption = widgetCaptionText(caption);
      try {
        if (s.surface) {
          await api.editMessageWidgetData({ chat_id: s.surface.chat, message_id: s.surface.message, chat_data: state.chat, public_data: state.public });
          try {
            const edited = await ctx.api.editMessageCaption(s.surface.chat, s.surface.message, { caption, parse_mode: "HTML", reply_markup: state.keyboard });
            if (typeof edited === "object" && edited.caption !== undefined) visibleCaption = edited.caption;
          } catch (error) {
            if (!(error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description))) throw error;
          }
        } else {
          const sent = await api.sendWidget({ chat_id: ctx.chat!.id, html: mealWidgetHtml(ctx.user.lang),
            chat_data: state.chat, public_data: state.public, caption, parse_mode: "HTML", allow_queries: true, reply_markup: state.keyboard });
          s.surface = { kind: "widget", chat: ctx.chat!.id, message: sent.message_id, page: JSON.parse(state.chat).p };
          if (sent.caption !== undefined) visibleCaption = sent.caption;
        }
        await saveSurface(id, ctx.user.id, s);
        return { message_id: s.surface.message, caption: visibleCaption };
      } catch (error) {
        // A failed presentation must not log the meal twice or expose API/provider payloads.
        console.warn("Meal widget unavailable; using text", { errorType: error instanceof Error ? error.name : typeof error });
        if (s.surface) { s.surface.retired = true; await saveSurface(id, ctx.user.id, s); }
        return;
      }
    },
    install(bot, actions) {
      bot.use(async (ctx, next) => {
        const query = widgetQuery(ctx);
        const data = query?.data ?? ctx.callbackQuery?.data;
        if (!data) return next();
        const match = /^ux:(\d+):(\d+):([a-z-]+)(?::([\d.]+))?$/.exec(data);
        if (!match || new TextEncoder().encode(data).length > 64 || query && query.type.type !== "data") return query ? undefined : next();
        const id = Number(match[1]), s = await cfg.store.getProductDraft<Session>(id, ctx.user.id);
        // Session ownership alone is insufficient: copied data must not control another message.
        if (s?.kind !== "meal_editor" || !s.surface) return query ? undefined : next();
        const sameMessage = s.surface.chat === (query?.chat?.id ?? ctx.chat?.id)
          && s.surface.message === (query?.message_id ?? ctx.callbackQuery?.message?.message_id);
        // The replacement text editor keeps this draft, but its buttons belong to a different message.
        if (!query && s.surface.retired && !sameMessage) return next();
        if (!query) await ctx.answerCallbackQuery();
        if (!sameMessage) return;
        if (s.surface.retired) {
          if (!s.surface.retirementSynced) await retire(ctx, id, s);
          return;
        }
        const action = !enabled(ctx.user) ? "text" : match[3];
        await actions.run(ctx, id, Number(match[2]), action, match[4]);
      });
    },
  };
}
