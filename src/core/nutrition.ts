import type { Nutrients } from "./types";

export const ZERO: Nutrients = { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };

export function scale(per100: Nutrients, grams: number): Nutrients {
  const k = grams / 100;
  return {
    kcal: per100.kcal * k,
    protein: per100.protein * k,
    fat: per100.fat * k,
    carbs: per100.carbs * k,
    fiber: per100.fiber * k,
  };
}

export function sum(list: Nutrients[]): Nutrients {
  return list.reduce(
    (a, n) => ({
      kcal: a.kcal + n.kcal,
      protein: a.protein + n.protein,
      fat: a.fat + n.fat,
      carbs: a.carbs + n.carbs,
      fiber: a.fiber + n.fiber,
    }),
    ZERO,
  );
}

export function rounded(n: Nutrients): Nutrients {
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return { kcal: Math.round(n.kcal), protein: r1(n.protein), fat: r1(n.fat), carbs: r1(n.carbs), fiber: r1(n.fiber) };
}

/**
 * Energy from macros (EU factors: 4/4/9, fiber 2). A big mismatch means a broken DB row or a bad model estimate.
 * Alcohol (7 kcal/g) is not tracked, so drinks can legitimately fail this.
 */
export function isPlausible(per100: Nutrients): boolean {
  if (per100.kcal < 0 || per100.kcal > 950) return false;
  const fromMacros = 4 * per100.protein + 4 * per100.carbs + 9 * per100.fat + 2 * per100.fiber;
  if (per100.kcal < 40 && fromMacros < 40) return true;
  return Math.abs(fromMacros - per100.kcal) / Math.max(per100.kcal, 1) < 0.3;
}
