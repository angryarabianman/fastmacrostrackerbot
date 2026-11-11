import type { Context, MiddlewareFn } from "grammy";

interface FeedbackOptions { noticeAfterMs?: number; typingEveryMs?: number; requestTimeoutMs?: number }

/** Temporary feedback spans the whole update, including multiple model calls and the final card send. */
export function processingFeedback<C extends Context>(notice: (ctx: C) => string, options: FeedbackOptions = {}): MiddlewareFn<C> {
  const { noticeAfterMs = 8000, typingEveryMs = 4000, requestTimeoutMs = 2000 } = options;
  return async (ctx, next) => {
    if (!ctx.message?.text || ctx.message.text.trimStart().startsWith("/")) return next();
    let finished = false, noticeId: number | undefined;
    let typingTimer: ReturnType<typeof setTimeout> | undefined;
    const controllers = new Set<AbortController>();
    type Signal = NonNullable<Parameters<C["reply"]>[2]>;

    // Feedback is best effort: a failed or stuck Telegram request cannot stall food processing.
    async function request<T>(send: (signal: Signal) => Promise<T>): Promise<T | undefined> {
      const controller = new AbortController(); controllers.add(controller);
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<undefined>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(undefined); }, requestTimeoutMs);
      });
      try { return await Promise.race([send(controller.signal as unknown as Signal), deadline]); }
      catch { return undefined; }
      finally { clearTimeout(timer!); controllers.delete(controller); }
    }
    const erase = (id: number) => request(signal => ctx.api.deleteMessage(ctx.chat!.id, id, signal));
    async function typing() {
      await request(signal => ctx.replyWithChatAction("typing", {}, signal));
      if (!finished) typingTimer = setTimeout(() => { void typing(); }, typingEveryMs);
    }
    void typing();
    const noticeTimer = setTimeout(() => {
      void request(signal => ctx.reply(notice(ctx), { disable_notification: true }, signal).then(async message => {
        // Even an API transport that delivers after cancellation must not leave a late progress message.
        if (finished) await erase(message.message_id);
        else noticeId = message.message_id;
      }));
    }, noticeAfterMs);
    try { await next(); }
    finally {
      finished = true;
      clearTimeout(typingTimer); clearTimeout(noticeTimer);
      for (const controller of controllers) controller.abort();
      if (noticeId !== undefined) await erase(noticeId);
    }
  };
}
