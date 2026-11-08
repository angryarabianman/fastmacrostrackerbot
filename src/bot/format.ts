// Telegram messages support only bold/italic/code/blockquote and emoji — no colors or layout.
// Emoji rule: only icons the code picks (never guessed per food), one per block — the meal by time of day,
// fixed section icons (📊 📅 📆 🎯 👤) and day statuses.
import type { Norm, Profile } from "../core/norms";
import { localTime } from "../core/days";
import type { Nutrients } from "../core/types";
import { type DayStatus, midpoint, type Range, type WeekSummary } from "../core/week";
import { texts } from "./i18n";
import { type DayTotal, itemTotal, type Lang, type Meal, type MealItem } from "./store";
import type { Product } from "../core/products";
import { scale } from "../core/nutrition";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const num = (lang: Lang, n: number, digits = 0) =>
  new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-GB", { maximumFractionDigits: digits }).format(n);

const STATUS_ICON: Record<DayStatus, string> = {
  ok: "🟢", low: "🔵", over: "🟡", high: "🔴", progress: "⏳", empty: "⚪", future: "▫️",
};

export type CardKind = "logged" | "info" | "edited";

/** Meal by local time "HH:MM": the day starts at 4 am, so 00:00–03:59 is still a late snack. */
export function mealOf(time: string): { key: "breakfast" | "lunch" | "dinner" | "late"; icon: string } {
  const h = Number(time.slice(0, 2));
  if (h >= 4 && h < 11) return { key: "breakfast", icon: "🍳" };
  if (h >= 11 && h < 16) return { key: "lunch", icon: "🍲" };
  if (h >= 16 && h < 22) return { key: "dinner", icon: "🍝" };
  return { key: "late", icon: "🌙" };
}

/** Day key → "четверг, 5 ноября" / "Thursday 5 November". */
export function dayTitle(lang: Lang, day: string, opts: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }) {
  const s = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", { ...opts, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Macro targets for a kcal range: protein and fat follow body weight, carbs fill the middle of the range. */
export function macroTargets(norm: Norm, range: Range) {
  const kcal = midpoint(range);
  return { protein: norm.protein, fat: norm.fat, carbs: Math.max(0, Math.round((kcal - norm.protein * 4 - norm.fat * 9) / 4)) };
}

export const rangeText = (lang: Lang, r: Range) => (r.min === r.max ? num(lang, r.min) : `${num(lang, r.min)}–${num(lang, r.max)}`);

export const macrosLine = (lang: Lang, n: Pick<Nutrients, "protein" | "fat" | "carbs">) =>
  texts(lang).macros(num(lang, n.protein), num(lang, n.fat), num(lang, n.carbs));

const isEstimate = (i: MealItem) => i.match === "estimate" || i.match === "none" || Boolean(i.approx);

/** "200 г", "≈120 г", "2 шт · 120 г", or just "1 шт" when the label is per piece and its weight is unknown. */
export function amountText(lang: Lang, i: MealItem): string {
  const t = texts(lang);
  // millilitres stay millilitres when the user wrote them; grams = ml is the parser's (and the tables') assumption
  const grams = `${i.grams_estimated ? "≈" : ""}${num(lang, i.grams)} ${i.measure === "ml" ? t.ml : t.g}`;
  if (i.count && (i.measure === "tbsp" || i.measure === "tsp")) return `${num(lang, i.count, 2)} ${t.spoons[i.measure]} · ${grams}`;
  if (!i.count || !i.unit) return grams;
  const counted = `${num(lang, i.count, 2)} ${t.units[i.unit]}`;
  return i.unit_grams_known === false ? counted : `${counted} · ${grams}`;
}

export function itemBlock(lang: Lang, i: MealItem, per100 = false): string {
  const t = texts(lang);
  if (i.components?.length) return `<b>${esc(i.label)}</b> · ${amountText(lang, i)}\n\n` + i.components.map((x) => itemBlock(lang, x, per100)).join("\n\n");
  const tot = per100 && i.unit_grams_known !== false ? i.per100 : itemTotal(i);
  const approx = isEstimate(i) ? "≈" : "";
  // say where the numbers come from when they are the user's own
  const source = i.match === "personal" ? `\n<i>${t.savedMark}</i>` : "";
  return (
    `<b>${esc(i.label)}</b> · ${amountText(lang, i)}\n` +
    `<code>${approx}${num(lang, tot.kcal)} ${t.kcal} · ${t.macros(num(lang, tot.protein, 1), num(lang, tot.fat, 1), num(lang, tot.carbs, 1))}</code>` +
    (per100 && i.unit_grams_known === false ? `\n<i>${t.editor.noPer100}</i>` : "") +
    source
  );
}

/** Foods below this many kcal each (spices, garlic, a few leaves) are shown together as «Мелочи». */
export const MINOR_KCAL = 20;

/**
 * Splits off the small things when there are at least two of them next to a real food, so a card reads
 * "курица + картошка + сыр + мелочи". They stay separate items and count in the totals.
 */
export function splitMinor(items: MealItem[]): { main: MealItem[]; minor: MealItem[] } {
  const minor = items.filter((i) => itemTotal(i).kcal < MINOR_KCAL);
  if (minor.length < 2 || minor.length === items.length) return { main: items, minor: [] };
  return { main: items.filter((i) => !minor.includes(i)), minor };
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function sumOf(items: MealItem[]): Nutrients {
  const z = { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };
  for (const i of items) {
    const n = itemTotal(i);
    z.kcal += n.kcal; z.protein += n.protein; z.fat += n.fat; z.carbs += n.carbs; z.fiber += n.fiber ?? 0;
  }
  return z;
}

function cardHeader(lang: Lang, kind: CardKind, time?: string): string {
  const t = texts(lang);
  if (kind === "info" || !time) return `🔎 <b>${t.info}</b>`;
  const meal = mealOf(time);
  const name = t.meal[meal.key];
  return `${meal.icon} <b>${kind === "logged" ? t.logged(name) : t.edited(name)}</b> · ${time}`;
}

export function mealCard(lang: Lang, kind: CardKind, items: MealItem[], total: Nutrients, time?: string, per100 = false): string {
  const t = texts(lang);
  const { main, minor } = splitMinor(items);
  const parts = [
    cardHeader(lang, kind, time),
    ...(per100 ? [`<i>${t.editor.modePer100}</i>`] : []),
    [...main.map((i) => itemBlock(lang, i, per100)), ...(minor.length ? [`<b>${t.minor}</b>\n\n${minor.map((i) => itemBlock(lang, i, per100)).join("\n\n")}`] : [])].join("\n\n"),
  ];
  if (items.length > 1 || items.some((i) => i.components?.length) || kind !== "info") {
    parts.push(`<blockquote><b>${t.total}: ${num(lang, total.kcal)} ${t.kcal}</b>\n${macrosLine(lang, total)}</blockquote>`);
  }
  if (items.some(isEstimate)) parts.push(`<i>${t.estimateNote}</i>`);
  return parts.join("\n\n");
}

/**
 * A pasted recipe before it is saved: the whole batch, and its ingredients folded into an expandable quote
 * (Telegram's <blockquote expandable>) so a 20-line recipe does not fill the screen.
 */
export function recipeCard(lang: Lang, name: string | null, items: MealItem[], total: Nutrients, cookedGrams: number | null): string {
  const t = texts(lang);
  const grams = cookedGrams ?? items.reduce((a, i) => a + i.grams, 0);
  const approx = items.some(isEstimate) ? "≈" : "";
  const { main, minor } = splitMinor(items);
  const line = (i: MealItem) => `${esc(i.label)} · ${amountText(lang, i)} · ${isEstimate(i) ? "≈" : ""}${num(lang, itemTotal(i).kcal)} ${t.kcal}`;
  const lines = main.map(line);
  if (minor.length) {
    const kcal = Math.round(sumOf(minor).kcal);
    lines.push(`${t.minor}: ${esc(minor.map((i) => lowerFirst(i.label)).join(", "))} · ${num(lang, kcal)} ${t.kcal}`);
  }
  return [
    `📖 <b>${name ? t.recipeTitle(esc(name)) : t.recipeNoName}</b>`,
    `${t.recipeWhole} · ${num(lang, Math.round(grams))} ${t.g}\n<b>${approx}${num(lang, total.kcal)} ${t.kcal}</b> · ${macrosLine(lang, total)}`,
    `<blockquote expandable>${t.recipeComposition(items.length)}\n${lines.join("\n")}</blockquote>`,
  ].join("\n\n");
}

function bar(ratio: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

const pct = (eaten: number, target: number) => (target > 0 ? Math.round((eaten / target) * 100) : 0);

/** "в норме" / "до нормы ещё 800" / "перебор 350" */
function dayState(lang: Lang, eaten: number, range: Range): string {
  const t = texts(lang);
  if (eaten < range.min) return t.toMin(num(lang, range.min - eaten));
  if (eaten <= range.max) return t.inRange;
  return t.over(num(lang, eaten - range.max));
}

/** The bar fills up to the upper bound of the norm. */
export function progressLine(lang: Lang, eaten: number, range: Range): string {
  const t = texts(lang);
  return (
    `📊 <b>${t.today}:</b> ${num(lang, eaten)} ${t.of} ${rangeText(lang, range)} ${t.kcal}\n` +
    `<code>${bar(eaten / range.max)}</code> ${pct(eaten, range.max)}% · ${dayState(lang, eaten, range)}`
  );
}

function weekStrip(lang: Lang, week: WeekSummary): string {
  return week.days.map((d) => `${dayTitle(lang, d.day, { weekday: "short" })} ${STATUS_ICON[d.status]}`).join(" · ");
}

const MACRO_ICON = ["🥩", "🧈", "🍞"];

// No <pre>/tables here: Telegram renders <pre> as a code block with a "copy" header,
// and plain text uses a proportional font, so the layout is one fact per line instead of columns.
export function todayView(
  lang: Lang, day: string, meals: (Meal & { time: string })[], norm: Norm, range: Range, week: WeekSummary,
): string {
  const t = texts(lang);
  const eaten = meals.reduce(
    (a, m) => ({ kcal: a.kcal + m.total.kcal, protein: a.protein + m.total.protein, fat: a.fat + m.total.fat, carbs: a.carbs + m.total.carbs }),
    { kcal: 0, protein: 0, fat: 0, carbs: 0 },
  );
  const m = macroTargets(norm, range);
  const macro = (i: number, value: number, target: number) =>
    `${MACRO_ICON[i]} ${t.macroNames[i]} — <b>${num(lang, Math.round(value))}</b> ${t.of} ${num(lang, target)} ${t.g}`;

  const lines = [
    `📅 <b>${esc(dayTitle(lang, day))}</b>`,
    "",
    `🔥 <b>${num(lang, eaten.kcal)}</b> ${t.of} ${rangeText(lang, range)} ${t.kcal}`,
    `<code>${bar(eaten.kcal / range.max)}</code> ${pct(eaten.kcal, range.max)}% · ${dayState(lang, eaten.kcal, range)}`,
    "",
    macro(0, eaten.protein, m.protein),
    macro(1, eaten.fat, m.fat),
    macro(2, eaten.carbs, m.carbs),
    "",
    `🍽 <b>${t.mealsTitle}</b>`,
  ];
  if (!meals.length) lines.push(`<i>${t.noMeals}</i>`);
  for (const meal of meals) {
    const names = meal.items.map((i) => i.label).join(", ");
    lines.push(`${mealOf(meal.time).icon} ${meal.time} · ${esc(names)} — <b>${num(lang, meal.total.kcal)}</b>`);
  }
  lines.push("", `<b>${t.weekTitle}</b>`, weekStrip(lang, week));
  return lines.join("\n");
}

/** Longer names are cut so time and kcal stay visible on a narrow phone screen. */
const MEAL_BUTTON_NAMES = 24;

/** A meal's button under /today: "🍲 13:15 Курица, орзо · 610". Buttons are plain text, no HTML. */
export function mealButton(lang: Lang, meal: Meal & { time: string }): string {
  const names = meal.items.map((i) => i.label).join(", ");
  const short = names.length > MEAL_BUTTON_NAMES ? `${names.slice(0, MEAL_BUTTON_NAMES - 1).replace(/[\s,]+$/, "")}…` : names;
  return `${mealOf(meal.time).icon} ${meal.time} ${short} · ${num(lang, meal.total.kcal)}`;
}

/** Short weekday + day of month: "Пн 2" / "Mon 2". */
export function shortDay(lang: Lang, day: string): string {
  return `${dayTitle(lang, day, { weekday: "short" })} ${Number(day.slice(8))}`;
}

export const weekRange = (lang: Lang, week: WeekSummary) =>
  `${dayTitle(lang, week.days[0].day, { day: "numeric", month: "short" })} – ${dayTitle(lang, week.days[6].day, { day: "numeric", month: "short" })}`;

export function weekView(lang: Lang, today: string, week: WeekSummary, totals: Record<string, DayTotal>, norm: Norm, range: Range): string {
  const t = texts(lang);
  const [P, F, C] = t.macroShort;
  const lines = [`📆 <b>${t.weekTitle}</b> · ${esc(weekRange(lang, week))}`, ""];

  // runs of days without entries and the days ahead are folded into one line each
  const span = (days: string[]) => (days.length === 1 ? shortDay(lang, days[0]) : `${shortDay(lang, days[0])} – ${shortDay(lang, days[days.length - 1])}`);
  let empty: string[] = [];
  const flushEmpty = () => {
    if (empty.length) lines.push(`⚪ ${span(empty)} — ${t.noEntries}`);
    empty = [];
  };

  for (const d of week.days) {
    if (d.status === "future") continue;
    const tot = totals[d.day];
    if (!tot) {
      if (d.day === today) {
        flushEmpty();
        lines.push(`⏳ <b>${shortDay(lang, d.day)}</b> · ${t.todayMark} — 0 ${t.kcal}`);
      } else empty.push(d.day);
      continue;
    }
    flushEmpty();
    const icon = d.status === "progress" ? "⏳" : STATUS_ICON[d.status];
    lines.push(
      `${icon} <b>${shortDay(lang, d.day)}</b>${d.day === today ? ` · ${t.todayMark}` : ""} — <b>${num(lang, tot.kcal)}</b> ${t.kcal}`,
      `<i>      ${P} ${num(lang, Math.round(tot.protein))} · ${F} ${num(lang, Math.round(tot.fat))} · ${C} ${num(lang, Math.round(tot.carbs))}</i>`,
    );
  }
  flushEmpty();

  const ahead = week.days.filter((d) => d.status === "future");
  if (ahead.length) {
    lines.push(`▫️ ${span(ahead.map((d) => d.day))} — ${t.ahead}`);
  }

  const m = macroTargets(norm, range);
  lines.push("", `🎯 <b>${t.normTitle}:</b> ${rangeText(lang, range)} ${t.kcal}`, `<i>      ${P} ${m.protein} · ${F} ${m.fat} · ${C} ${m.carbs}</i>`);
  if (week.loggedDays) lines.push("", t.weekAverage(num(lang, week.average), week.goodDays, week.loggedDays));
  if (week.days.some((d) => ["low", "over", "high"].includes(d.status))) lines.push("", `<i>${t.legend}</i>`);
  return lines.join("\n");
}

/** Profile card: one line per field, then the norm. Buttons for each field are added by the bot. */
export function profileCard(lang: Lang, p: Profile, tz: string, own: boolean, norm: Norm, range: Range, now: Date): string {
  const t = texts(lang);
  const f = t.fields;
  const goal = p.goal === "maintain" ? t.goal.maintain : `${t.goal[p.goal]}, ${t.paceValue(p.goal, num(lang, p.paceKgPerWeek, 2))}`;
  const m = macroTargets(norm, range);
  return [
    `👤 <b>${t.profileTitle}</b>`,
    "",
    `${f.sex} — ${t.sex[p.sex]}`,
    `${f.age} — ${t.ageValue(p.age)}`,
    `${f.height} — ${t.heightValue(num(lang, p.heightCm, 1))}`,
    `${f.weight} — ${t.weightValue(num(lang, p.weightKg, 1))}`,
    `${f.gym} — ${t.gymValue(p.gymPerWeek)}`,
    `${f.activity} — ${t.activity[p.activity]}`,
    `${f.goal} — ${goal}`,
    `${f.tz} — ${t.tzValue(localTime(now, tz))}`,
    `${f.lang} — ${t.langName[lang]}`,
    "",
    `🎯 <b>${f.norm}: ${rangeText(lang, range)} ${t.kcal}</b> · ${own ? t.normOwn : t.normCalc}`,
    `<i>${macrosLine(lang, m)}</i>`,
    "",
    t.pickField,
  ].join("\n");
}

/** "120 ккал · Б 20 · Ж 5 · У 3 на 100 г · 1 уп. = 180 г" */
export function productDetails(lang: Lang, p: Product): string {
  const t = texts(lang);
  const parts: string[] = [];
  const perUnit = p.units.find((u) => u.grams === null);
  if (p.kind === "recipe") {
    const serving = p.units.find((u) => u.key === "serving")?.grams ?? p.total_grams ?? 0;
    const n = p.per100 ? scale(p.per100, serving) : null;
    parts.push(`${t.units.serving} ${num(lang, serving)} ${t.g}${n ? ` · ${num(lang, n.kcal)} ${t.kcal}` : ""}`);
    const portions = serving > 0 && p.total_grams ? Math.round(p.total_grams / serving) : 1;
    if (portions > 1) parts.push(t.ofRecipe(portions));
  } else if (p.per100) {
    const r = (x: number) => num(lang, x, 1);
    parts.push(perUnit
      ? `${r(p.per100.kcal)} ${t.kcal} · ${t.macros(r(p.per100.protein), r(p.per100.fat), r(p.per100.carbs))} · ${t.perUnitDetails(t.units[perUnit.key])}`
      : t.per100Details(r(p.per100.kcal), r(p.per100.protein), r(p.per100.fat), r(p.per100.carbs)));
  }
  for (const u of p.units) {
    if (u.grams !== null && p.kind !== "recipe") parts.push(t.unitDetails(t.units[u.key], num(lang, u.grams)));
  }
  if (p.estimated) parts.push(t.approxDetails);
  return parts.join(" · ");
}

export function productsView(lang: Lang, products: Product[]): string {
  const t = texts(lang);
  if (!products.length) return t.productsEmpty;
  const lines = [t.productsTitle, ""];
  for (const p of products) {
    lines.push(`<b>${esc(p.name)}</b>${p.kind === "recipe" ? ` · <i>${t.dishMark}</i>` : ""}`, esc(productDetails(lang, p)), "");
  }
  lines.push(t.productsHint);
  return lines.join("\n");
}
