// Runs the bot on this machine with long polling and a local SQLite file — no Cloudflare needed.
//   bun run bot
// Needs TELEGRAM_BOT_TOKEN and OPENROUTER_API_KEY in .env; ADMIN_TELEGRAM_ID is printed by the bot if missing.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createBot, setCommands } from "../bot/app";
import { migrate } from "../bot/sql";
import { DEFAULT_MODEL, openRouterChain } from "../core/llm";
import { bunSql } from "./bun-sql";
import { renderPng } from "./png";
import { refreshFoods } from "./refresh-foods";
import { POLL_TIMEOUT_SECONDS } from "../bot/telegram";

const DATA = join(import.meta.dir, "..", "..", "data");
const FOODS = join(DATA, "foods.sqlite");
const DB = join(DATA, "bot.sqlite");

const need = (name: string) => {
  const v = process.env[name];
  if (!v) {
    console.error(`Set ${name} in .env first.`);
    process.exit(1);
  }
  return v;
};
const token = need("TELEGRAM_BOT_TOKEN");
const apiKey = need("OPENROUTER_API_KEY");
const adminId = process.env.ADMIN_TELEGRAM_ID ? Number(process.env.ADMIN_TELEGRAM_ID) : null;

// the bot DB starts as a copy of the food DB, so foods and user data live in one file — like in D1
if (!existsSync(DB)) {
  if (!existsSync(FOODS)) {
    console.error("data/foods.sqlite is missing — run `bun run build:db` first.");
    process.exit(1);
  }
  copyFileSync(FOODS, DB);
}
const db = new Database(DB);
db.exec("PRAGMA journal_mode = WAL;");
const sql = bunSql(db);
await migrate(sql);
if (existsSync(FOODS) && refreshFoods(db, FOODS)) console.log("food database updated from data/foods.sqlite");

const model = process.env.KBJU_MODEL ?? DEFAULT_MODEL;
const bot = createBot({
  token,
  sql,
  llm: openRouterChain({ apiKey, specs: model }),
  adminId,
  mealUi: process.env.KBJU_MEAL_UI === "widget" ? "widget" : "text",
  limits: { perDay: Number(process.env.LIMIT_PER_DAY ?? 50), perMinute: Number(process.env.LIMIT_PER_MINUTE ?? 5) },
  renderPng,
});
await setCommands(bot);
// a webhook (set later for Cloudflare) blocks long polling
await bot.api.deleteWebhook();
console.log(`model: ${model}; admin: ${adminId ?? "not set — send /start to the bot to get your id"}`);
await bot.start({ timeout: POLL_TIMEOUT_SECONDS, allowed_updates: ["message", "callback_query", "widget_query" as never],
  onStart: (me) => console.log(`@${me.username} is running. Ctrl-C to stop.`) });
