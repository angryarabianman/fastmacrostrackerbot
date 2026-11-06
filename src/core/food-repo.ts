import type { Food } from "./types";

/** Implemented over bun:sqlite locally and over Cloudflare D1 in the bot — same schema. */
export interface FoodRepo {
  search(query: string, limit: number): Promise<Food[]>;
  get(id: string): Promise<Food | null>;
}

/** name_en + state → food id. Shared between users: one person teaches the bot, everyone benefits. */
export interface AliasStore {
  get(key: string): Promise<string | null>;
  put(key: string, foodId: string): Promise<void>;
}

export const aliasKey = (nameEn: string, state: string) =>
  `${nameEn.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${state}`;

const STOPWORDS = new Set(["a", "an", "and", "the", "of", "with", "in", "or", "to", "for"]);

/**
 * Words that describe preparation, not the food. Thousands of rows contain "raw" or "cooked",
 * so they only take part in re-ranking, never in the FTS match itself.
 */
const STATE_WORDS = new Set([
  "raw", "dry", "dried", "cooked", "boiled", "fried", "baked", "grilled", "roasted", "stewed", "steamed",
  "fresh", "whole", "plain", "uncooked", "prepared",
]);

export function queryTokens(query: string): string[] {
  return [...new Set((query.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t)))];
}

/** FTS5 MATCH expression over the food words: each as stemmed term or prefix, OR-ed. */
export function ftsExpression(tokens: string[]): string {
  const foodWords = tokens.filter((t) => !STATE_WORDS.has(t));
  return (foodWords.length ? foodWords : tokens).map((t) => `("${t}" OR "${t}"*)`).join(" OR ");
}

// only plural "s": "apples" → "apple", "tomatoes" → "tomatoe" (still a prefix match for "tomato")
const stem = (w: string) => w.replace(/ies$/, "y").replace(/([^s])s$/, "$1");

/**
 * Which table wins when several have the same food: CoFID (UK, names written in English), then CIQUAL (France, names
 * translated from French), then USDA (American, only for what the European tables lack).
 */
const SOURCE_RANK: Record<string, number> = { cofid: 2, ciqual: 1, usda: 0 };
export const sourceRank = (f: Pick<Food, "source">) => SOURCE_RANK[f.source] ?? 0;

/**
 * Re-rank FTS hits: more query tokens covered first; then names that start with the query's
 * first word (USDA/CIQUAL put the main food first: "Apples, raw" beats "Croissants, apple");
 * then CoFID, CIQUAL, USDA in this order; then shorter, more generic names; then the FTS bm25 order.
 */
export function rerank(tokens: string[], hits: Food[]): Food[] {
  const qs = tokens.map(stem);
  const scored = hits.map((f, i) => {
    const words = (f.name.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);
    const covered = qs.filter((q) => words.some((w) => w === q || w.startsWith(q))).length;
    const head = words[0] !== undefined && qs[0] !== undefined && words[0].startsWith(qs[0]) ? 1 : 0;
    return { f, covered, head, eu: sourceRank(f), len: words.length, i };
  });
  scored.sort((a, b) => b.covered - a.covered || b.head - a.head || b.eu - a.eu || a.len - b.len || a.i - b.i);
  return scored.map((s) => s.f);
}
