import { GrammyError, HttpError, type Context, type MiddlewareFn, type Transformer } from "grammy";

// Polling must finish before the API deadline, including time to reconnect.
export const TELEGRAM_TIMEOUT_SECONDS = 15;
export const POLL_TIMEOUT_SECONDS = 10;
const CALLBACK_TIMEOUT_MS = 2000;

/** Polling precedes user middleware, so its network failures need their own safe diagnostics. */
export const logPollingFailures: Transformer = async (prev, method, payload, signal) => {
  if (method !== "getUpdates") return prev(method, payload, signal);
  const started = Date.now();
  try {
    const result = await prev(method, payload, signal);
    if (!result.ok) console.warn("Telegram polling failed", { durationMs: Date.now() - started, code: result.error_code });
    return result;
  } catch (error) {
    if (!signal?.aborted) console.warn("Telegram polling failed", { durationMs: Date.now() - started, errorType: error instanceof Error ? error.name : "unknown" });
    throw error;
  }
};

/** Stopping Telegram's button spinner must never prevent the actual, independently validated action. */
export function resilientCallbacks<C extends Context>(timeoutMs = CALLBACK_TIMEOUT_MS): MiddlewareFn<C> {
  return async (ctx, next) => {
    if (ctx.callbackQuery) {
      const answer = ctx.answerCallbackQuery.bind(ctx);
      ctx.answerCallbackQuery = async (options, signal) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        let timer: ReturnType<typeof setTimeout>;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("Callback acknowledgement timed out"));
            controller.abort();
          }, timeoutMs);
        });
        try {
          // grammY's Node declarations use an older signal polyfill, with the same abort/event interface.
          const requestSignal = controller.signal as unknown as NonNullable<Parameters<typeof answer>[1]>;
          return await Promise.race([answer(options, requestSignal), deadline]);
        } catch (error) {
          const expired = error instanceof GrammyError && error.error_code === 400
            && /query is too old|query ID is invalid|response timeout expired/i.test(error.description);
          const transient = error instanceof HttpError || controller.signal.aborted
            || error instanceof GrammyError && (error.error_code === 429 || error.error_code >= 500);
          if (!signal?.aborted && (expired || transient)) {
            console.warn("Telegram callback acknowledgement skipped", { reason: expired ? "expired" : controller.signal.aborted ? "timeout" : "network" });
            return true;
          }
          throw error;
        } finally { clearTimeout(timer!); signal?.removeEventListener("abort", abort); }
      };
    }
    await next();
  };
}

export interface UpdateTiming {
  durationMs: number;
  telegram: { method: string; durationMs: number }[];
  messageAgeMs?: number;
}

/** Store only durations and API method names; request payloads can contain private data. */
export function measureUpdates<C extends Context>(report: (ctx: C, timing: UpdateTiming) => Promise<void>, clock = Date.now, slowMs = 3000): MiddlewareFn<C> {
  return async (ctx, next) => {
    const started = clock(), telegram: UpdateTiming["telegram"] = [];
    ctx.api.config.use(async (prev, method, payload, signal) => {
      const at = clock();
      try { return await prev(method, payload, signal); }
      finally { telegram.push({ method, durationMs: clock() - at }); }
    });
    try { await next(); }
    finally {
      const durationMs = clock() - started;
      if (durationMs >= slowMs) await report(ctx, { durationMs, telegram,
        ...(ctx.message ? { messageAgeMs: Math.max(0, started - ctx.message.date * 1000) } : {}) });
    }
  };
}
