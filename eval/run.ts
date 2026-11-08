// Runs eval/cases.json through the recognition pipeline for one or several models and compares them.
//   bun eval/run.ts                                   the free default model, $0
//   bun eval/run.ts --cases chicken-orzo,edit-grams   subset
//   bun eval/run.ts --paid --models deepseek/deepseek-v4.1-flash@off,qwen/qwen3.8-flash@low      costs money: ask first
//   bun eval/run.ts --paid --models "nvidia/nemotron-3.5-super-vl:free@off+deepseek/deepseek-v4.1-flash@off"  (with fallback)
// Models compared on 2026-11-05/06 and their results are in README.md.
// Needs OPENROUTER_API_KEY. Alias cache is off so every model is measured on its own.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openRouterChain } from "../src/core/llm";
import { recognize } from "../src/core/recognize";
import type { Recognition } from "../src/core/types";
import { sqliteFoodRepo } from "../src/local/sqlite-repo";
import { evalArgs, modelSpecs } from "./args";
import { type Case, type CaseScore, score } from "./score";

const args = evalArgs(["cases", "concurrency", "timeout"]);
const arg = (name: string) => (typeof args[name] === "string" ? (args[name] as string) : undefined);

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("Set OPENROUTER_API_KEY first.");
  process.exit(1);
}

const models = modelSpecs(args);
const only = arg("cases")?.split(",");
const concurrency = Number(arg("concurrency") ?? 4);
const allCases: Case[] = await Bun.file(join(import.meta.dir, "cases.json")).json();
const cases = only ? allCases.filter((c) => only.includes(c.id)) : allCases;
const foods = sqliteFoodRepo();

interface Run { model: string; caseId: string; result: Recognition | null; error?: string; score: CaseScore; cost: number; latencyMs: number }

/** Actual account spend. Failed requests (timeouts, runaway reasoning) are billed too but never reach usage.cost. */
async function accountSpend(): Promise<number> {
  const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${apiKey}` } });
  return ((await res.json()) as { data: { usage: number } }).data.usage;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const runs: Run[] = [];
const spent = new Map<string, number>();
for (const model of models) {
  const before = await accountSpend();
  process.stdout.write(`${model} `);
  const llm = openRouterChain({ apiKey, specs: model, timeoutMs: Number(arg("timeout") ?? 30_000) });
  const modelRuns = await pool(cases, concurrency, async (c): Promise<Run> => {
    let result: Recognition | null = null;
    let error: string | undefined;
    try {
      result = await recognize(c.text, { llm, foods, fixing: c.fixing });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    process.stdout.write(".");
    return {
      model, caseId: c.id, result, error, score: score(c, result, error),
      cost: result?.usage.reduce((a, u) => a + u.cost, 0) ?? 0,
      latencyMs: result?.usage.reduce((a, u) => a + u.latencyMs, 0) ?? 0,
    };
  });
  runs.push(...modelRuns);
  // usage is updated asynchronously on OpenRouter side
  await Bun.sleep(5000);
  spent.set(model, (await accountSpend()) - before);
  console.log();
}

// ---- report ----
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "—");
const rows = models.map((model) => {
  const rs = runs.filter((r) => r.model === model);
  const ok = rs.filter((r) => r.result);
  const withKcal = rs.filter((r) => r.score.kcalOk !== null);
  const expected = rs.reduce((a, r) => a + r.score.itemsExpected, 0);
  const matched = rs.reduce((a, r) => a + r.score.itemsMatched, 0);
  const cost = spent.get(model) ?? 0;
  const lat = ok.map((r) => r.latencyMs).sort((a, b) => a - b);
  return {
    model,
    pass: pct(rs.filter((r) => r.score.pass).length, rs.length),
    intent: pct(rs.filter((r) => r.score.intentOk).length, rs.length),
    food: pct(matched, expected),
    kcal: pct(withKcal.filter((r) => r.score.kcalOk).length, withKcal.length),
    errors: rs.length - ok.length,
    "p50 ms": lat[Math.floor(lat.length / 2)] ?? 0,
    "spent $": cost.toFixed(3),
    "$/1k msgs": rs.length ? ((cost / rs.length) * 1000).toFixed(2) : "—",
  };
});
console.log();
console.table(rows);

for (const model of models) {
  const failed = runs.filter((r) => r.model === model && !r.score.pass);
  if (!failed.length) continue;
  console.log(`\n── ${model}: ${failed.length} failed`);
  for (const r of failed) console.log(`  ${r.caseId}: ${r.score.failures.join("; ")}`);
}

const dir = join(import.meta.dir, "results");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await Bun.write(file, JSON.stringify({ models, rows, runs }, null, 2));
console.log(`total spent this run: ${[...spent.values()].reduce((a, b) => a + b, 0).toFixed(3)}`);
console.log(`\nfull results: ${file}`);
