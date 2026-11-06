export type Sex = "male" | "female";
export type DailyActivity = "sedentary" | "moderate" | "active";
export type Goal = "cut" | "maintain" | "bulk";

export interface Profile {
  sex: Sex;
  age: number;
  heightCm: number;
  weightKg: number;
  gymPerWeek: number; // 0..7 training sessions per week
  activity: DailyActivity; // non-gym daily activity
  goal: Goal;
  paceKgPerWeek: number; // positive, e.g. 0.5; ignored for "maintain"
}

export interface Norm {
  bmr: number;
  activityFactor: number;
  tdee: number;
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
}

const KCAL_PER_KG = 7700;
const ACTIVITY_BONUS: Record<DailyActivity, number> = { sedentary: 0, moderate: 0.1, active: 0.2 };

const round10 = (x: number) => Math.round(x / 10) * 10;

function bmrRaw(p: Profile): number {
  // Mifflin–St Jeor
  return 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age + (p.sex === "male" ? 5 : -161);
}

export function bmr(p: Profile): number {
  return Math.round(bmrRaw(p));
}

export function activityFactor(gymPerWeek: number, activity: DailyActivity): number {
  const f = 1.2 + 0.05 * Math.min(Math.max(gymPerWeek, 0), 6) + ACTIVITY_BONUS[activity];
  return Math.round(f * 1000) / 1000;
}

export function dailyNorm(p: Profile): Norm {
  const base = bmrRaw(p);
  const factor = activityFactor(p.gymPerWeek, p.activity);
  const tdee = base * factor;
  const delta = (p.paceKgPerWeek * KCAL_PER_KG) / 7;

  let kcal = tdee;
  if (p.goal === "cut") {
    // deficit at most 25% of TDEE, and never below BMR or a sane floor
    kcal = Math.max(tdee - Math.min(delta, 0.25 * tdee), base, p.sex === "male" ? 1500 : 1200);
  } else if (p.goal === "bulk") {
    kcal = tdee + Math.min(delta, 0.15 * tdee);
  }
  kcal = round10(kcal);

  const protein = Math.round(p.weightKg * (p.goal === "cut" ? 2.0 : 1.8));
  const fat = Math.round(Math.max(p.weightKg * 0.9, (kcal * 0.2) / 9));
  const carbs = Math.round(Math.max(0, (kcal - protein * 4 - fat * 9) / 4));

  return { bmr: Math.round(base), activityFactor: factor, tdee: Math.round(tdee), kcal, protein, fat, carbs };
}
