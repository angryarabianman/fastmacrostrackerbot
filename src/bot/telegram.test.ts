import { expect, spyOn, test } from "bun:test";
import { Bot, Context, HttpError, type Transformer } from "grammy";
import { logPollingFailures, measureUpdates, POLL_TIMEOUT_SECONDS, resilientCallbacks, TELEGRAM_TIMEOUT_SECONDS, type UpdateTiming } from "./telegram";

const info = { id: 42, is_bot: true, first_name: "Test", username: "test_bot" } as never;
const update = { update_id: 1, callback_query: { id: "query", from: { id: 2, is_bot: false, first_name: "Test" },
  chat_instance: "test", data: "edit", message: { message_id: 1, date: 0, chat: { id: 2, type: "private" }, text: "card" } } } as never;

function callbacks(api: Transformer, signal?: Parameters<Context["answerCallbackQuery"]>[1]) {
  const bot = new Bot("test", { botInfo: info }); let actions = 0;
  bot.api.config.use(api); bot.use(resilientCallbacks(5));
  bot.callbackQuery("edit", async (ctx) => { await ctx.answerCallbackQuery({ text: "notice" }, signal); actions++; });
  return { run: () => bot.handleUpdate(update), actions: () => actions };
}

test("an expired Telegram acknowledgement never prevents the requested button action", async () => {
  const bot = callbacks(async () => ({ ok: false, error_code: 400,
    description: "Bad Request: query is too old and response timeout expired or query ID is invalid" }));
  await bot.run(); expect(bot.actions()).toBe(1);
});

test("a network failure while acknowledging a button does not prevent its action", async () => {
  const bot = callbacks(async () => { throw new HttpError("Network request failed", new Error("connection reset")); });
  await bot.run(); expect(bot.actions()).toBe(1);
});

test("a stuck acknowledgement is aborted and bounded even if the transport never settles", async () => {
  let requestSignal: { aborted: boolean } | undefined;
  const bot = callbacks(async (_prev, _method, _payload, signal) => { requestSignal = signal; return new Promise(() => {}); });
  await bot.run(); expect(bot.actions()).toBe(1); expect(requestSignal?.aborted).toBe(true);
});

test("unrelated Telegram validation errors are not silently swallowed", async () => {
  const bot = callbacks(async () => ({ ok: false, error_code: 400, description: "Bad Request: TEXT_TOO_LONG" }));
  await expect(bot.run()).rejects.toThrow("TEXT_TOO_LONG"); expect(bot.actions()).toBe(0);
});

test("explicit cancellation of an acknowledgement is preserved", async () => {
  const controller = new AbortController(); controller.abort();
  const bot = callbacks(async () => { throw new HttpError("Network request aborted", new Error("abort")); },
    controller.signal as unknown as Parameters<Context["answerCallbackQuery"]>[1]);
  await expect(bot.run()).rejects.toThrow("aborted"); expect(bot.actions()).toBe(0);
});

test("the polling hold time leaves room before the network request deadline", () => {
  expect(POLL_TIMEOUT_SECONDS).toBeLessThan(TELEGRAM_TIMEOUT_SECONDS);
  expect(TELEGRAM_TIMEOUT_SECONDS).toBeLessThan(30);
});

test("polling errors are diagnosed without logging URLs, tokens or the error payload", async () => {
  const warning = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const bot = new Bot("test", { botInfo: info });
    bot.api.config.use(async () => { throw new HttpError("sensitive-error-data", { secret: "sensitive-error-data" }); });
    bot.api.config.use(logPollingFailures);
    await expect(bot.api.getUpdates()).rejects.toThrow("sensitive-error-data");
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls[0][0]).toBe("Telegram polling failed");
    expect(warning.mock.calls[0][1]).toMatchObject({ errorType: "HttpError" });
    expect(JSON.stringify(warning.mock.calls)).not.toContain("sensitive-error-data");
  } finally { warning.mockRestore(); }
});

for (const duration of [2, 40]) test(`update timings separate Telegram waits from other work without logging payloads: ${duration}`, async () => {
  let now = 0; const reports: UpdateTiming[] = [];
  const bot = new Bot("test", { botInfo: info });
  bot.api.config.use(async () => { now += 2; return { ok: true, result: true } as never; });
  bot.use(measureUpdates(async (_ctx, timing) => { reports.push(timing); }, () => now, 30));
  bot.callbackQuery("edit", async (ctx) => { await ctx.answerCallbackQuery({ text: "private text" }); now += duration; });
  await bot.handleUpdate(update);
  if (duration === 2) expect(reports).toHaveLength(0);
  else {
    expect(reports).toEqual([{ durationMs: 42, telegram: [{ method: "answerCallbackQuery", durationMs: 2 }] }]);
    expect(JSON.stringify(reports)).not.toContain("private text"); expect(JSON.stringify(reports)).not.toContain("query");
  }
});
