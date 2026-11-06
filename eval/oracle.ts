// Offline sanity check of eval/cases.json against the DB, no model involved:
// every expected item must have DB foods matching its patterns (catches typos in patterns).
// The kcal span is printed for eyeballing ranges; it is not a verdict — "shortest name"
// is a poor proxy for the right entry ("Oil, oat" for oats), so ranges are reviewed by hand.
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { type Case, nameMatches } from "./score";

const db = new Database(join(import.meta.dir, "..", "data", "foods.sqlite"), { readonly: true });
const foods = db.query("SELECT id, name, kcal FROM foods").all() as { id: string; name: string; kcal: number }[];
const cases: Case[] = await Bun.file(join(import.meta.dir, "cases.json")).json();

let problems = 0;
for (const c of cases) {
  const items = [...(c.items ?? []), ...(c.edits?.flatMap((e) => (e.item ? [e.item] : [])) ?? [])];
  if (!items.length) continue;
  let lo = 0, hi = 0, generic = 0, estimated = false;
  const notes: string[] = [];
  for (const it of items) {
    const hits = foods.filter((f) => nameMatches(f.name, it.match));
    const g = it.grams ?? (it.grams_range ? (it.grams_range[0] + it.grams_range[1]) / 2 : 100);
    if (!hits.length) {
      if (!it.allow_estimate) { notes.push(`  ✗ no DB food for [${it.match.join(", ")}]`); problems++; }
      else notes.push(`  · [${it.match.join(", ")}] not in DB → model estimate`);
      estimated = true;
      continue;
    }
    const kc = hits.map((h) => h.kcal).sort((a, b) => a - b);
    // the shortest name is usually the generic entry
    const gen = [...hits].sort((a, b) => a.name.length - b.name.length)[0];
    lo += (kc[0] * g) / 100;
    hi += (kc[kc.length - 1] * g) / 100;
    generic += (gen.kcal * g) / 100;
    notes.push(`  · [${it.match.join(", ")}] ${hits.length} hits, ${kc[0]}–${kc[kc.length - 1]} kcal/100g; generic "${gen.name}" ${gen.kcal}`);
  }
  const span = estimated ? "" : ` (DB span ${Math.round(lo)}–${Math.round(hi)}, shortest names ≈ ${Math.round(generic)})`;
  console.log(`${c.id}: range ${c.kcal?.join("–") ?? "—"}${span}`);
  for (const n of notes) console.log(n);
}
console.log(`\n${problems} problem(s)`);
