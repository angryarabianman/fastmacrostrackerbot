import type { Api, Context } from "grammy";
import type { InlineKeyboardMarkup } from "grammy/types";
import type { BotContext } from "../context";

// grammY 1.46 predates Bot API 10.4. Keep the temporary SDK boundary in this module.
export interface WidgetQuery {
  id: string;
  from: NonNullable<Context["from"]>;
  chat?: NonNullable<Context["chat"]>;
  message_id?: number;
  type: { type: string };
  data: string;
}
export const widgetQuery = (ctx: Context): WidgetQuery | undefined =>
  (ctx.update as unknown as { widget_query?: WidgetQuery }).widget_query;

interface WidgetApi {
  sendWidget(p: { chat_id: number; html: string; chat_data: string; public_data: string; caption: string;
    parse_mode: "HTML"; allow_queries: true; reply_markup: InlineKeyboardMarkup }): Promise<{ message_id: number; caption?: string }>;
  editMessageWidgetData(p: { chat_id: number; message_id: number; chat_data: string; public_data: string }): Promise<true>;
  answerWidgetQuery(p: { widget_query_id: string; data?: string }, signal?: AbortSignal): Promise<true>;
}
export const widgetApi = (api: Api) => api.raw as unknown as WidgetApi;

/** Actor loading and access checks stay shared with normal updates. Acknowledge even rejected queries. */
export async function widgetIngress(ctx: BotContext, next: () => Promise<void>) {
  const query = widgetQuery(ctx);
  if (!query) return next();
  // Inline/shared widgets are outside this private-chat experiment.
  if (!query.chat || query.chat.type !== "private" || query.chat.id !== query.from.id || !query.message_id) return;
  ctx.externalActor = query.from;
  ctx.externalChat = query.chat;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<void>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(); }, 2000); });
  const ack = Promise.race([deadline, widgetApi(ctx.api).answerWidgetQuery({ widget_query_id: query.id }, controller.signal)
    .catch(() => { console.warn("Widget acknowledgement failed"); })]);
  try { await next(); }
  finally { await ack; clearTimeout(timer!); }
}
