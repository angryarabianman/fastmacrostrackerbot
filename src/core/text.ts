// Loose word matching between what the user wrote and the names of their own products.
// Russian inflects word endings ("яйца"/"яйцо", "творог"/"творога"), so words are compared by their stem-ish prefix.
// It only decides which own products are shown to the model as candidates; the model makes the final call.

const STOPWORDS = new Set([
  "мой", "моя", "моё", "мое", "мои", "моего", "моей", "моих", "и", "с", "со", "в", "на", "из", "для", "без", "по",
  "my", "the", "and", "with", "of", "for", "in",
]);

export function wordKeys(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .map((w) => w.slice(0, Math.max(3, Math.min(4, w.length - 1))));
}

export function sharesWord(a: string, b: string): boolean {
  const keys = new Set(wordKeys(a));
  return wordKeys(b).some((k) => keys.has(k));
}

const words = (s: string) =>
  (s.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Every word of `name` is in `text` with typos and other endings allowed — up to a third of its letters differ:
 * "куричку мокорони" covers "Курочка макаронии", "Курица" does not cover "Курица с орзо".
 */
export function coversWordsLoosely(text: string, name: string): boolean {
  const have = words(text);
  const need = words(name);
  return need.length > 0 && need.every((w) => have.some((h) => editDistance(h, w) <= Math.max(1, Math.floor(w.length / 3))));
}

/** Every word of `name` is in `text`, in any form: "Гречка с котлетой" covers "Гречка с котлетами", "Курица" does not cover "Курица с орзо". */
export function coversWords(text: string, name: string): boolean {
  const keys = new Set(wordKeys(text));
  const need = wordKeys(name);
  return need.length > 0 && need.every((k) => keys.has(k));
}
