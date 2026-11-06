import { InlineKeyboard } from "grammy";
import { EUROPE_ZONES, localTime, tzOffsetMinutes, zoneFromLocalTime } from "../core/days";
import { type DailyActivity, dailyNorm, type Goal, type Profile, type Sex } from "../core/norms";
import { calcRange, parseRange, type Range } from "../core/week";
import { texts } from "./i18n";
import type { Lang, Onboarding, User } from "./store";
import { num, rangeText } from "./format";

export type Step = "lang" | "sex" | "age" | "height" | "weight" | "gym" | "activity" | "goal" | "pace" | "tz" | "norm";
const ORDER: Step[] = ["lang", "sex", "age", "height", "weight", "gym", "activity", "goal", "pace", "tz", "norm"];

const NUMERIC: Partial<Record<Step, { min: number; max: number; key: keyof Profile }>> = {
  age: { min: 14, max: 100, key: "age" },
  height: { min: 120, max: 230, key: "heightCm" },
  weight: { min: 35, max: 300, key: "weightKg" },
};

// kg per week the user may type
const PACE_RANGE: Record<"cut" | "bulk", [number, number]> = { cut: [0.1, 1.2], bulk: [0.1, 0.75] };
// recommended pace as a share of body weight per week
const PACE_RECOMMENDED: Record<"cut" | "bulk", number> = { cut: 0.006, bulk: 0.0025 };

/** Fresh profile. A user who already picked a language starts right at the questions. */
export const start = (lang?: Lang): Onboarding => (lang ? { step: "sex", draft: { lang } } : { step: "lang", draft: {} });

/** Fields that can be edited one by one from the profile card. */
export const EDITABLE: Step[] = ["sex", "age", "height", "weight", "gym", "activity", "goal", "norm", "tz", "lang"];

export function editField(u: User, step: Step): Onboarding {
  return { step, draft: { ...u.profile!, tz: u.tz, target: u.target, lang: u.lang }, edit: true };
}

export function nextStep(o: Onboarding): Step | null {
  // editing one field: only a new goal needs a follow-up question
  if (o.edit) return o.step === "goal" && o.draft.goal !== "maintain" ? "pace" : null;
  let i = ORDER.indexOf(o.step as Step) + 1;
  if (ORDER[i] === "pace" && o.draft.goal === "maintain") i++;
  return ORDER[i] ?? null;
}

const round05 = (x: number) => Math.round(x * 20) / 20;

/** Norm the draft profile would get with this pace (all earlier answers are known from the pace step on). */
function normFor(o: Onboarding, pace = o.draft.paceKgPerWeek ?? 0) {
  const d = o.draft;
  return dailyNorm({
    sex: d.sex!, age: d.age!, heightCm: d.heightCm!, weightKg: d.weightKg!, gymPerWeek: d.gymPerWeek!,
    activity: d.activity!, goal: d.goal!, paceKgPerWeek: pace,
  });
}
const kcalFor = (o: Onboarding, pace: number) => normFor(o, pace).kcal;

export function recommendedPace(o: Onboarding): number {
  const goal = o.draft.goal === "bulk" ? "bulk" : "cut";
  return Math.max(PACE_RANGE[goal][0], round05((o.draft.weightKg ?? 70) * PACE_RECOMMENDED[goal]));
}

// progress shown while filling the profile for the first time; the pace belongs to the goal question
const PROGRESS: Partial<Record<Step, number>> = { sex: 1, age: 2, height: 3, weight: 4, gym: 5, activity: 6, goal: 7, pace: 7, tz: 8 };
const PROGRESS_TOTAL = 8;

const SEX_ICON: Record<Sex, string> = { male: "🙋‍♂️", female: "🙋‍♀️" };
const ACTIVITY_ICON: Record<DailyActivity, string> = { sedentary: "🪑", moderate: "🚶", active: "🏗" };
const GOAL_ICON: Record<Goal, string> = { cut: "📉", maintain: "⚖️", bulk: "📈" };

/**
 * The question for the current step. In a fresh profile it gets a greeting and a progress line, and the last
 * step (the norm) is sent with a confetti effect; editing a single field gets the plain question.
 */
export function ask(lang: Lang, o: Onboarding, now: Date): { text: string; keyboard?: InlineKeyboard; effect?: boolean } {
  const q = question(lang, o, now);
  if (o.edit) return q;
  const t = texts(lang);
  const n = PROGRESS[o.step as Step];
  let text = n ? `${t.progress(n, PROGRESS_TOTAL)}\n${q.text}` : q.text;
  if (o.step === "sex" && o.intro) text = `${t.greeting}\n\n${text}`;
  return { ...q, text, effect: o.step === "norm" };
}

function question(lang: Lang, o: Onboarding, now: Date): { text: string; keyboard?: InlineKeyboard } {
  const t = texts(lang);
  const kb = new InlineKeyboard();
  const cb = (value: string | number) => `ob:${o.step}:${value}`;
  switch (o.step as Step) {
    case "lang":
      kb.text("Русский", cb("ru")).text("English", cb("en"));
      return { text: "Выбери язык · Choose your language", keyboard: kb };
    case "sex":
      (["male", "female"] as Sex[]).forEach((s) => kb.text(`${SEX_ICON[s]} ${t.sex[s]}`, cb(s)));
      return { text: t.askSex, keyboard: kb };
    case "age":
      return { text: t.askAge };
    case "height":
      return { text: t.askHeight };
    case "weight":
      return { text: t.askWeight };
    case "gym":
      for (let n = 0; n <= 7; n++) {
        kb.text(String(n), cb(n));
        if (n === 3) kb.row();
      }
      return { text: t.askGym, keyboard: kb };
    case "activity":
      (["sedentary", "moderate", "active"] as DailyActivity[]).forEach((a) => kb.text(`${ACTIVITY_ICON[a]} ${t.activity[a]}`, cb(a)).row());
      return { text: t.askActivity, keyboard: kb };
    case "goal":
      (["cut", "maintain", "bulk"] as Goal[]).forEach((g) => kb.text(`${GOAL_ICON[g]} ${t.goal[g]}`, cb(g)).row());
      return { text: t.askGoal, keyboard: kb };
    case "pace": {
      const goal = o.draft.goal === "bulk" ? "bulk" : "cut";
      const rec = recommendedPace(o);
      const w = o.draft.weightKg ?? 70;
      const lo = round05(w * PACE_RECOMMENDED[goal] * (goal === "cut" ? 5 / 6 : 0.8));
      const hi = round05(w * PACE_RECOMMENDED[goal] * (goal === "cut" ? 5 / 3 : 2));
      kb.text(t.paceButton(goal, num(lang, rec, 2), num(lang, kcalFor(o, rec))), cb(rec));
      return { text: t.askPace(goal, num(lang, lo, 2), num(lang, hi, 2)), keyboard: kb };
    }
    case "tz": {
      // one button per distinct offset, labelled with the time the user should see on their clock
      const seen = new Set<number>();
      for (const z of EUROPE_ZONES) {
        const off = tzOffsetMinutes(now, z);
        if (seen.has(off)) continue;
        seen.add(off);
        kb.text(localTime(now, z), cb(z));
      }
      return { text: t.askTz, keyboard: kb };
    }
    case "norm": {
      const n = normFor(o);
      const range = calcRange(n.kcal);
      kb.text(`${t.normOk}: ${rangeText(lang, range)}`, cb("ok"));
      return { text: t.askNorm(rangeText(lang, range), num(lang, n.bmr), num(lang, n.tdee), !o.edit), keyboard: kb };
    }
  }
  throw new Error(`unknown onboarding step ${o.step}`);
}

const parseNumber = (text: string) => Number(text.trim().replace(",", ".").replace(/[^\d.]+$/u, "").trim());

/** Free-text answer. Returns an error text or the updated state. */
export function answerText(lang: Lang, o: Onboarding, text: string, now: Date): { error: string } | { next: Onboarding } {
  const t = texts(lang);
  const step = o.step as Step;

  if (step === "pace") {
    const goal = o.draft.goal === "bulk" ? "bulk" : "cut";
    let kg = parseNumber(text.replace(/^[−+-]/, ""));
    // "500", "500 г", "500g" are grams
    if (/[гg]\s*$/iu.test(text.trim()) && !/кг|kg/i.test(text) || kg >= 10) kg = kg / 1000;
    const [min, max] = PACE_RANGE[goal];
    if (!Number.isFinite(kg) || kg < min || kg > max) return { error: t.badPace(num(lang, min, 2), num(lang, max, 2)) };
    return { next: { ...o, draft: { ...o.draft, paceKgPerWeek: Math.round(kg * 100) / 100 } } };
  }

  if (step === "norm") {
    const range = parseRange(text);
    if (!range) return { error: t.badRange };
    return { next: { ...o, draft: { ...o.draft, target: range } } };
  }

  if (step === "tz") {
    const zone = zoneFromLocalTime(now, text);
    if (!zone) return { error: t.badTime };
    return { next: { ...o, draft: { ...o.draft, tz: zone } } };
  }

  const spec = NUMERIC[step];
  if (!spec) return { error: ask(lang, o, now).text };
  const n = parseNumber(text);
  if (!Number.isFinite(n) || n < spec.min || n > spec.max) return { error: t.badNumber(spec.min, spec.max) };
  return { next: { ...o, draft: { ...o.draft, [spec.key]: Math.round(n * 10) / 10 } } };
}

/** Button answer. Returns null if the button belongs to another step (an old message was tapped). */
export function answerChoice(o: Onboarding, step: string, value: string): Onboarding | null {
  if (step !== o.step) return null;
  const d = { ...o.draft };
  switch (step as Step) {
    case "lang": d.lang = value === "en" ? "en" : "ru"; break;
    case "sex": d.sex = value as Sex; break;
    case "gym": d.gymPerWeek = Number(value); break;
    case "activity": d.activity = value as DailyActivity; break;
    case "goal":
      d.goal = value as Goal;
      if (d.goal === "maintain") d.paceKgPerWeek = 0;
      break;
    case "pace": d.paceKgPerWeek = Number(value); break;
    case "tz": d.tz = value; break;
    case "norm": d.target = null; break;
    default: return null;
  }
  return { ...o, draft: d, ...(step === "lang" && !o.edit ? { intro: true } : {}) };
}

export function finished(o: Onboarding): { profile: Profile; tz: string; target: Range | null } | null {
  const d = o.draft;
  if (!d.sex || !d.age || !d.heightCm || !d.weightKg || d.gymPerWeek === undefined || !d.activity || !d.goal || !d.tz) return null;
  return {
    profile: {
      sex: d.sex, age: d.age, heightCm: d.heightCm, weightKg: d.weightKg, gymPerWeek: d.gymPerWeek,
      activity: d.activity, goal: d.goal, paceKgPerWeek: d.paceKgPerWeek ?? 0,
    },
    tz: d.tz,
    target: d.target ?? null,
  };
}
