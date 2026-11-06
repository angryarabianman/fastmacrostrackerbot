import { weekDays } from "./days";

/** Daily calorie norm. The same every day: eating little yesterday never raises today's norm. */
export interface Range {
  min: number;
  max: number;
}

/**
 * ok: within the norm (or a bit under) · low: well below it · over: up to +10% · high: more than that
 * progress: today, not at the norm yet · empty: nothing logged · future
 */
export type DayStatus = "ok" | "low" | "over" | "high" | "progress" | "empty" | "future";

export const OVER_RATIO = 1.1;
export const LOW_RATIO = 0.85;

const round50 = (x: number) => Math.round(x / 50) * 50;

/** Range around a calculated norm: ±5%, on a 50 kcal grid. */
export function calcRange(kcal: number): Range {
  return { min: round50(kcal * 0.95), max: round50(kcal * 1.05) };
}

export const midpoint = (r: Range) => Math.round((r.min + r.max) / 2);

/** "2000-2200", "2 000 – 2 200", "2100" (→ 2050–2150). */
export function parseRange(text: string): Range | null {
  const nums = (text.replace(/(\d)[\s .](?=\d{3}\b)/g, "$1").match(/\d+/g) ?? []).map(Number);
  if (nums.length === 0 || nums.length > 2) return null;
  const [a, b] = nums.length === 1 ? [nums[0] - 50, nums[0] + 50] : [Math.min(...nums), Math.max(...nums)];
  if (a < 1000 || b > 6000 || b - a > 1500) return null;
  return { min: a, max: b };
}

export function dayStatus(eaten: number, range: Range, isToday = false): DayStatus {
  if (eaten === 0) return isToday ? "progress" : "empty";
  if (eaten < range.min) return isToday ? "progress" : eaten < range.min * LOW_RATIO ? "low" : "ok";
  if (eaten <= range.max) return "ok";
  if (eaten <= range.max * OVER_RATIO) return "over";
  return "high";
}

export interface WeekDay {
  day: string;
  eaten: number;
  status: DayStatus;
}

export interface WeekSummary {
  days: WeekDay[];
  /** finished days (before today) with anything logged — today is still in progress */
  loggedDays: number;
  /** of those, within the norm */
  goodDays: number;
  /** average kcal over those days */
  average: number;
}

export function weekSummary(args: { today: string; range: Range; eatenByDay: Record<string, number> }): WeekSummary {
  const { today, range, eatenByDay } = args;
  const days = weekDays(today).map((day): WeekDay => {
    if (day > today) return { day, eaten: 0, status: "future" };
    const eaten = eatenByDay[day] ?? 0;
    return { day, eaten, status: dayStatus(eaten, range, day === today) };
  });
  const logged = days.filter((d) => d.day < today && d.eaten > 0);
  return {
    days,
    loggedDays: logged.length,
    goodDays: logged.filter((d) => d.status === "ok").length,
    average: logged.length ? Math.round(logged.reduce((a, d) => a + d.eaten, 0) / logged.length) : 0,
  };
}

/**
 * kcal above (+) or below (−) the norm over the week so far, counted from the nearest edge of the range.
 * Days without entries are unknown, not zero. Today counts only once it is over the norm: it is not finished yet.
 */
export function weekBalance(week: WeekSummary, range: Range, today: string): number {
  let sum = 0;
  for (const d of week.days) {
    if (d.day > today || d.eaten === 0) continue;
    if (d.eaten > range.max) sum += d.eaten - range.max;
    else if (d.eaten < range.min && d.day < today) sum += d.eaten - range.min;
  }
  return sum;
}
