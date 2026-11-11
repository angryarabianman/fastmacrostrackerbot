import { expect, test } from "bun:test";
import { Bot, type Transformer } from "grammy";
import { texts } from "./i18n";
import { processingFeedback } from "./processing";

const info = { id: 42, is_bot: true, first_name: "Test", username: "test_bot" } as never;
const update = (text = "cheese 40g") => ({ update_id: 1, message: { message_id: 1, date: 0,
  chat: { id: 2, type: "private" }, from: { id: 2, is_bot: false, first_name: "Test" }, text } }) as never;
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
interface Call { method: string; text?: string; chat_id?: number; message_id?: number; disable_notification?: boolean }
function fixture(lang: "ru" | "en" = "ru", override?: Transformer) {
  const bot = new Bot("test", { botInfo: info }), calls: Call[] = [];
  const notice = deferred(), repeatedTyping = deferred();
  let sequence = 10, typing = 0;
  bot.api.config.use(async (prev, method, payload, signal) => {
    const call = { method, ...payload } as Call; calls.push(call);
    if (method === "sendChatAction" && ++typing === 2) repeatedTyping.resolve();
    if (method === "sendMessage" && call.text === texts(lang).processing) notice.resolve();
    if (override) return override(prev, method, payload, signal);
    return { ok: true, result: method === "sendMessage" ? { message_id: ++sequence,
      date: 0, chat: { id: 2, type: "private" }, text: call.text } : true } as never;
  });
  bot.use(processingFeedback(() => texts(lang).processing, { noticeAfterMs: 8, typingEveryMs: 3, requestTimeoutMs: 15 }));
  return { bot, calls, notice: notice.promise, repeatedTyping: repeatedTyping.promise };
}

test("fast processing sends no extra messages and cancels both feedback timers", async () => {
  const { bot, calls } = fixture();
  bot.on("message:text", ctx => ctx.reply("done"));
  await bot.handleUpdate(update());
  const completed = calls.length;
  await Bun.sleep(20);
  expect(calls).toHaveLength(completed);
  expect(calls.filter(c => c.method === "sendMessage").map(c => c.text)).toEqual(["done"]);
  expect(calls.filter(c => c.method === "sendChatAction")).toHaveLength(1);
});

for (const lang of ["ru", "en"] as const) test(`${lang}: slow processing renews typing and removes its single quiet notice after the result`, async () => {
  const { bot, calls, notice, repeatedTyping } = fixture(lang), release = deferred();
  bot.on("message:text", async ctx => { await release.promise; await ctx.reply("done"); });
  const run = bot.handleUpdate(update());
  await Promise.all([notice, repeatedTyping]);
  // Keep working beyond another notice interval: there must still be only one notice.
  await Bun.sleep(15);
  release.resolve(); await run;
  const messages = calls.filter(c => c.method === "sendMessage");
  expect(messages.map(c => c.text)).toEqual([texts(lang).processing, "done"]);
  expect(messages[0].disable_notification).toBe(true);
  expect(calls.filter(c => c.method === "deleteMessage")).toEqual([{ method: "deleteMessage", chat_id: 2, message_id: 11 }] as Call[]);
  expect(calls.findIndex(c => c.method === "deleteMessage")).toBeGreaterThan(calls.findIndex(c => c.text === "done"));
  const completed = calls.length; await Bun.sleep(20); expect(calls).toHaveLength(completed);
});

test("a failed calculation removes its progress notice and preserves the original error", async () => {
  const { bot, calls, notice } = fixture(), release = deferred();
  bot.on("message:text", async () => { await release.promise; throw new Error("calculation failed"); });
  const run = bot.handleUpdate(update());
  await notice; await Bun.sleep(0); release.resolve();
  await expect(run).rejects.toThrow("calculation failed");
  expect(calls.filter(c => c.method === "deleteMessage").map(c => c.message_id)).toEqual([11]);
});

test("failed feedback requests never prevent delivering the result", async () => {
  const attempted = deferred();
  const { bot, calls } = fixture("en", async (_prev, method, payload) => {
    if (method === "sendChatAction" || method === "sendMessage" && (payload as { text?: string }).text === texts("en").processing) {
      if (method === "sendMessage") attempted.resolve();
      return { ok: false, error_code: 500, description: "feedback unavailable" } as never;
    }
    return { ok: true, result: { message_id: 99, date: 0, chat: { id: 2, type: "private" }, text: "done" } } as never;
  });
  bot.on("message:text", async ctx => { await attempted.promise; await ctx.reply("done"); });
  await bot.handleUpdate(update());
  expect(calls.filter(c => c.method === "sendMessage" && c.text === "done")).toHaveLength(1);
});

test("a notice delivered after processing finishes is deleted instead of appearing after the result", async () => {
  const sent = deferred<{ ok: true; result: object }>(), deleted = deferred(), release = deferred();
  const { bot, notice, calls } = fixture("ru", async (_prev, method, payload) => {
    if (method === "sendMessage" && (payload as { text?: string }).text === texts("ru").processing) return sent.promise as never;
    if (method === "deleteMessage") deleted.resolve();
    return { ok: true, result: method === "sendMessage" ? { message_id: 99,
      date: 0, chat: { id: 2, type: "private" }, text: "done" } : true } as never;
  });
  bot.on("message:text", async ctx => { await release.promise; await ctx.reply("done"); });
  const run = bot.handleUpdate(update()); await notice;
  release.resolve(); await run;
  sent.resolve({ ok: true, result: { message_id: 77, date: 0, chat: { id: 2, type: "private" }, text: texts("ru").processing } });
  await deleted.promise;
  expect(calls.filter(c => c.method === "deleteMessage").map(c => c.message_id)).toEqual([77]);
});

test("stuck typing and cleanup requests cannot hold the calculation indefinitely", async () => {
  const release = deferred(), signals: { aborted: boolean }[] = [];
  const { bot, notice, calls } = fixture("ru", async (_prev, method, payload, signal) => {
    if (method === "sendChatAction" || method === "deleteMessage") {
      signals.push(signal!); return new Promise(() => {});
    }
    return { ok: true, result: { message_id: (payload as { text?: string }).text === "done" ? 99 : 11,
      date: 0, chat: { id: 2, type: "private" }, text: "text" } } as never;
  });
  bot.on("message:text", async ctx => { await release.promise; await ctx.reply("done"); });
  const run = bot.handleUpdate(update()); await notice; await Bun.sleep(0);
  release.resolve(); await run;
  expect(calls.some(c => c.text === "done")).toBe(true);
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

test("profile and today commands never produce processing feedback", async () => {
  const { bot, calls } = fixture(); bot.on("message:text", ctx => ctx.reply("screen"));
  await bot.handleUpdate(update("/profile")); await bot.handleUpdate(update("/today"));
  expect(calls.map(c => c.method)).toEqual(["sendMessage", "sendMessage"]);
});
