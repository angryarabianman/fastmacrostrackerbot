import type { EditOp } from "../core/types";
import type { MealItem } from "./store";

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Does the user's word for a food ("курица") refer to this item ("Куриная грудка, сырая")?
 * Russian inflects heavily, so words are compared by their first 4 letters.
 */
function refersTo(target: string, item: MealItem): boolean {
  const key = (w: string) => w.slice(0, Math.min(4, w.length));
  const targetKeys = words(target).filter((w) => w.length >= 3).map(key);
  if (!targetKeys.length) return false;
  const itemKeys = new Set([...words(item.label), ...words(item.name_en)].map(key));
  return targetKeys.some((k) => itemKeys.has(k));
}

/** The item a target names; with no target, the only item. -1 when none fits. */
export function findIndex(items: MealItem[], target: string | null): number {
  if (target === null) return items.length === 1 ? 0 : -1;
  return items.findIndex((i) => refersTo(target, i));
}

export interface EditResult {
  items: MealItem[];
  applied: number;
  /** targets that matched nothing */
  missed: string[];
  /** items taken out by remove/replace */
  removed: MealItem[];
}

/** Applies edit ops from the parser to a stored meal. `newItems` are the parsed foods that replace/add refer to. */
export function applyEdits(current: MealItem[], edits: EditOp[], newItems: MealItem[]): EditResult {
  const items = current.map((i) => ({ ...i }));
  const missed: string[] = [];
  const removed: MealItem[] = [];
  const used = new Set<number>();
  let applied = 0;

  const newItem = (e: EditOp) => {
    const idx = e.item_index ?? newItems.findIndex((_, i) => !used.has(i));
    if (idx < 0 || idx >= newItems.length) return null;
    used.add(idx);
    return newItems[idx];
  };

  for (const e of edits) {
    if (e.action === "values") continue; // not an edit: the bot points to the item's 🏷 button
    if (e.action === "add") {
      const n = newItem(e);
      if (n) { items.push(n); applied++; }
      continue;
    }
    const i = findIndex(items, e.target);
    if (i < 0) {
      missed.push(e.target ?? "?");
      continue;
    }
    if (e.action === "set_grams" && e.grams != null && e.grams > 0) {
      items[i] = { ...items[i], grams: e.grams, grams_estimated: false };
      applied++;
    } else if (e.action === "remove") {
      removed.push(...items.splice(i, 1));
      applied++;
    } else if (e.action === "replace") {
      const n = newItem(e);
      if (!n) continue;
      // "не рис, а гречка" keeps the amount the user already gave
      const grams = n.grams_estimated ? items[i].grams : n.grams;
      removed.push(items[i]);
      items[i] = { ...n, grams, grams_estimated: n.grams_estimated && items[i].grams_estimated };
      applied++;
    }
  }
  return { items, applied, missed, removed };
}
