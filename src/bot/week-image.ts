// The /week picture: an SVG drawn by code (no model), turned into PNG by whatever renderer the runtime provides.
// Telegram turns photos into JPEG, so there is no transparency: the picture carries its own background, and the user
// picks a light or a dark one to match their Telegram theme (a bot cannot see the theme).
// The caption repeats the numbers as text, so they can be copied.
import type { Norm } from "../core/norms";
import { type DayStatus, type Range, type WeekSummary, weekBalance } from "../core/week";
import { dayTitle, esc, macroTargets, num, rangeText, shortDay } from "./format";
import { texts } from "./i18n";
import type { DayTotal, Lang } from "./store";

export type Theme = "light" | "dark";

/** How a day's macro compares with its target; "neutral" is today below the target — the day is not over. */
type CellState = "good" | "under" | "over" | "neutral";
type BarStatus = Exclude<DayStatus, "empty" | "future">;

interface Palette {
  bg: string;
  text: string;
  muted: string;
  faint: string;
  line: string;
  band: string;
  bandText: string;
  bar: Record<BarStatus, string>;
  /** [fill, text] */
  cell: Record<CellState, [string, string]>;
}

// Same hues as the text statuses: green on target, blue under, amber a bit over, red-orange well over.
const PALETTES: Record<Theme, Palette> = {
  light: {
    bg: "#FFFFFF", text: "#1F1E1B", muted: "#6E6D66", faint: "#B4B2A9", line: "#E7E5DE",
    band: "#DDF1E7", bandText: "#0F6E56",
    bar: { ok: "#1D9E75", low: "#378ADD", over: "#E3A21A", high: "#D85A30", progress: "#B4B2A9" },
    // solid fills in the bar colours: pale tints were hard to tell apart in a phone's chat preview
    cell: {
      good: ["#1D9E75", "#FFFFFF"], under: ["#378ADD", "#FFFFFF"], over: ["#D85A30", "#FFFFFF"], neutral: ["#ECEAE3", "#5F5E5A"],
    },
  },
  dark: {
    bg: "#18191C", text: "#F1F0EB", muted: "#A3A29B", faint: "#5F5E5A", line: "#2E3034",
    band: "#173A2E", bandText: "#7FD6B4",
    bar: { ok: "#2BB386", low: "#4A98E8", over: "#E8B03E", high: "#E8693F", progress: "#6B6A64" },
    cell: {
      good: ["#1F9A72", "#FFFFFF"], under: ["#3A86D6", "#FFFFFF"], over: ["#D9603A", "#FFFFFF"], neutral: ["#2E3034", "#B4B2A9"],
    },
  },
};

// Layout in SVG units, rendered ×2. Telegram shows the photo at roughly half this width in a phone's chat
// (~330 points), so the smallest text here is 18 → ~10 points there. Anything smaller belongs in the caption.
// The picture is wider than tall: Telegram for Android crops taller photos in the chat preview (top and bottom).
const W = 600;
const PAD = 24;
const LEFT = 98; // room for "норма" and the macro letters
const COL = (W - PAD - LEFT) / 7;
const CHART_TOP = 92;
const CHART_BOTTOM = 252;
const GRID_TOP = CHART_BOTTOM + 58;
const CELL_H = 40;
const CELL_GAP = 8;
const BAR_W = 38;
export const HEIGHT = GRID_TOP + 3 * CELL_H + 2 * CELL_GAP + 22;

const cx = (i: number) => LEFT + COL * i + COL / 2;
const f1 = (n: number) => Math.round(n * 10) / 10;

interface TextOpts {
  size: number;
  fill: string;
  weight?: number;
  anchor?: "start" | "middle" | "end";
  /** an outline in the background colour, so a line passing behind the text does not cut through it */
  halo?: string;
}

function text(x: number, y: number, s: string, o: TextOpts) {
  const halo = o.halo ? ` stroke="${o.halo}" stroke-width="5" stroke-linejoin="round" paint-order="stroke"` : "";
  return `<text x="${f1(x)}" y="${f1(y)}" font-size="${o.size}" font-weight="${o.weight ?? 400}" fill="${o.fill}" text-anchor="${o.anchor ?? "start"}"${halo}>${esc(s)}</text>`;
}

/** A bar from `bottom` up to `top`, with rounded top corners and a square base. */
function bar(x: number, top: number, w: number, fill: string, bottom = CHART_BOTTOM) {
  const r = Math.min(6, (bottom - top) / 2, w / 2);
  return `<path d="M${f1(x)} ${f1(bottom)}V${f1(top + r)}Q${f1(x)} ${f1(top)} ${f1(x + r)} ${f1(top)}H${f1(x + w - r)}Q${f1(x + w)} ${f1(top)} ${f1(x + w)} ${f1(top + r)}V${f1(bottom)}Z" fill="${fill}"/>`;
}

/** Gap between the norm part of a bar and the surplus on top of it, in the background colour. */
const SPLIT_GAP = 3;

/** Protein above its target is fine for gym-goers; fat and carbs are flagged both ways. Today is never "under" yet. */
export function macroState(index: number, value: number, target: number, finished: boolean): CellState {
  const ratio = target > 0 ? value / target : 1;
  if (index === 0) return ratio >= 0.85 ? "good" : finished ? "under" : "neutral";
  if (ratio > 1.2) return "over";
  if (ratio < 0.8) return finished ? "under" : "neutral";
  return "good";
}

/** "2–8 ноября" within one month, "30 октября – 5 ноября" across two. */
export function weekSpan(lang: Lang, week: WeekSummary): string {
  const first = week.days[0].day;
  const last = week.days[6].day;
  const long = (d: string) => dayTitle(lang, d, { day: "numeric", month: "long" });
  return first.slice(0, 7) === last.slice(0, 7) ? texts(lang).week.span(String(Number(first.slice(8))), long(last)) : `${long(first)} – ${long(last)}`;
}

export interface WeekData {
  lang: Lang;
  today: string;
  week: WeekSummary;
  totals: Record<string, DayTotal>;
  norm: Norm;
  range: Range;
}

/** The week's headline for the caption: "+2 122 ккал сверх нормы", "Все дни в норме" or the empty-week line. */
export function balanceLine(d: WeekData): string {
  const t = texts(d.lang).week;
  if (!d.week.days.some((x) => x.day <= d.today && x.eaten > 0)) return t.empty;
  const sum = weekBalance(d.week, d.range, d.today);
  if (sum === 0) return t.even;
  const kcal = num(d.lang, Math.abs(sum));
  return sum > 0 ? t.over(kcal) : t.under(kcal);
}

/** Average kcal and macros over finished days with entries; null when there are none yet. */
function averageLine(d: WeekData): string | null {
  const days = d.week.days.filter((x) => x.day < d.today && x.eaten > 0).map((x) => d.totals[x.day]).filter(Boolean);
  if (!days.length) return null;
  const avg = (k: keyof DayTotal) => Math.round(days.reduce((a, x) => a + x[k], 0) / days.length);
  const t = texts(d.lang);
  return `${t.week.average(days.length, num(d.lang, avg("kcal")))} · ${t.macros(num(d.lang, avg("protein")), num(d.lang, avg("fat")), num(d.lang, avg("carbs")))}`;
}

/**
 * Only what reads in the chat preview: the title, kcal bars against the norm band and protein/fat/carbs per day
 * coloured against their targets. The week's surplus, the exact norm, targets and averages are in the caption.
 */
export function weekSvg(d: WeekData, theme: Theme): string {
  const p = PALETTES[theme];
  const t = texts(d.lang);
  const { lang, today, week, totals, range } = d;
  const targets = macroTargets(d.norm, range);
  const out: string[] = [];

  out.push(text(PAD, 54, `${t.weekTitle} · ${weekSpan(lang, week)}`, { size: 30, weight: 600, fill: p.text }));

  // ---- kcal per day against the norm band ----
  const most = Math.max(0, ...week.days.map((x) => x.eaten));
  const top = Math.max(range.max * 1.3, most * 1.15);
  const y = (kcal: number) => CHART_BOTTOM - ((CHART_BOTTOM - CHART_TOP) * kcal) / top;
  const bandTop = y(range.max);
  const bandH = Math.max(4, y(range.min) - bandTop);
  out.push(`<rect x="${LEFT}" y="${f1(bandTop)}" width="${f1(W - PAD - LEFT)}" height="${f1(bandH)}" rx="2" fill="${p.band}"/>`);
  out.push(text(PAD, bandTop + bandH / 2 + 6, t.normTitle.toLowerCase(), { size: 18, weight: 600, fill: p.bandText }));
  out.push(`<line x1="${LEFT}" y1="${CHART_BOTTOM}" x2="${W - PAD}" y2="${CHART_BOTTOM}" stroke="${p.line}" stroke-width="2"/>`);

  const logged = (i: number) => week.days[i].status !== "future" && week.days[i].eaten > 0;
  week.days.forEach((day, i) => {
    if (!logged(i)) return;
    const x = cx(i) - BAR_W / 2;
    const fill = p.bar[day.status as BarStatus];
    // over the norm: the part up to the norm is green and only the surplus wears the warning colour —
    // a whole red bar made +600 kcal look like the whole day went wrong
    if (day.eaten > range.max) {
      out.push(`<rect x="${f1(x)}" y="${f1(bandTop)}" width="${BAR_W}" height="${f1(CHART_BOTTOM - bandTop)}" fill="${p.bar.ok}"/>`);
      out.push(bar(x, y(day.eaten), BAR_W, fill, bandTop - SPLIT_GAP));
    } else out.push(bar(x, y(day.eaten), BAR_W, fill));
  });
  // the top of the norm over the bars, so the part above it reads as the surplus; the values go on top of it
  out.push(`<line x1="${LEFT}" y1="${f1(bandTop)}" x2="${W - PAD}" y2="${f1(bandTop)}" stroke="${p.bandText}" stroke-width="2" stroke-dasharray="6 6" opacity="0.6"/>`);
  week.days.forEach((day, i) => {
    const x = cx(i);
    const isToday = day.day === today;
    if (logged(i)) {
      out.push(text(x, y(day.eaten) - 9, num(lang, Math.round(day.eaten)), { size: 21, weight: 600, fill: p.text, anchor: "middle", halo: p.bg }));
    } else if (day.status !== "future") {
      out.push(text(x, CHART_BOTTOM - 10, "—", { size: 20, fill: p.faint, anchor: "middle" }));
    }
    // today is a pill behind its label instead of a separate small word
    const labelY = CHART_BOTTOM + 34;
    if (isToday) out.push(`<rect x="${f1(x - COL / 2 + 3)}" y="${labelY - 25}" width="${f1(COL - 6)}" height="34" rx="17" fill="${p.line}"/>`);
    const labelFill = isToday ? p.text : day.status === "future" ? p.faint : p.muted;
    out.push(text(x, labelY, shortDay(lang, day.day), { size: 20, weight: isToday ? 600 : 400, fill: labelFill, anchor: "middle" }));
  });

  // ---- protein, fat, carbs per day, coloured by how close they are to the target ----
  const macroKeys = ["protein", "fat", "carbs"] as const;
  macroKeys.forEach((key, r) => {
    const rowY = GRID_TOP + r * (CELL_H + CELL_GAP);
    const mid = rowY + CELL_H / 2 + 7;
    out.push(text(PAD, mid, t.macroShort[r], { size: 24, weight: 600, fill: p.muted }));
    week.days.forEach((day, i) => {
      const x = cx(i);
      const tot = totals[day.day];
      if (day.status === "future" || !tot || day.eaten === 0) {
        if (day.status !== "future") out.push(text(x, mid, "·", { size: 22, fill: p.faint, anchor: "middle" }));
        return;
      }
      const [fill, ink] = p.cell[macroState(r, tot[key], targets[key], day.day < today)];
      out.push(`<rect x="${f1(x - COL / 2 + 4)}" y="${rowY}" width="${f1(COL - 8)}" height="${CELL_H}" rx="8" fill="${fill}"/>`);
      out.push(text(x, mid, num(lang, Math.round(tot[key])), { size: 22, weight: 600, fill: ink, anchor: "middle" }));
    });
  });

  const H = HEIGHT;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">` +
    `<rect width="${W}" height="${H}" fill="${p.bg}"/>${out.join("")}</svg>`
  );
}

/**
 * Caption under the picture: the headline and the norm, then every logged day with its macros and the average
 * inside an expandable quote — the numbers stay copyable as text. Telegram allows 1 024 characters; a full week takes ~450.
 */
export function weekCaption(d: WeekData): string {
  const t = texts(d.lang);
  const m = macroTargets(d.norm, d.range);
  const head = [
    `📆 <b>${t.weekTitle} · ${esc(weekSpan(d.lang, d.week))}</b>`,
    esc(balanceLine(d)),
    `🎯 ${esc(t.normLine(rangeText(d.lang, d.range), m.protein, m.fat, m.carbs))}`,
  ].join("\n");
  const days = d.week.days.filter((x) => x.day <= d.today && x.eaten > 0 && d.totals[x.day]);
  if (!days.length) return head;
  const lines = days.map((x) => {
    const tot = d.totals[x.day];
    const mark = x.day === d.today ? ` · ${t.todayMark}` : "";
    return `${shortDay(d.lang, x.day)}${mark} — ${num(d.lang, Math.round(tot.kcal))} ${t.kcal} · ${t.macros(num(d.lang, Math.round(tot.protein)), num(d.lang, Math.round(tot.fat)), num(d.lang, Math.round(tot.carbs)))}`;
  });
  const avg = averageLine(d);
  if (avg) lines.push(avg);
  return `${head}\n<blockquote expandable>${esc(lines.join("\n"))}</blockquote>`;
}
