import { describe, expect, test } from "bun:test";
import { addDays, dayKey, localTime, tzOffsetMinutes, weekDays, weekdayIndex, zoneFromLocalTime } from "./days";
import { activityFactor, bmr, dailyNorm, type Profile } from "./norms";
import { calcRange, dayStatus, parseRange, weekBalance, weekSummary } from "./week";

const male: Profile = {
  sex: "male", age: 28, heightCm: 180, weightKg: 80, gymPerWeek: 4, activity: "sedentary", goal: "cut", paceKgPerWeek: 0.5,
};

describe("norms", () => {
  test("male cut", () => {
    expect(bmr(male)).toBe(1790);
    expect(activityFactor(4, "sedentary")).toBe(1.4);
    expect(dailyNorm(male)).toEqual({ bmr: 1790, activityFactor: 1.4, tdee: 2506, kcal: 1960, protein: 160, fat: 72, carbs: 168 });
  });

  test("female aggressive cut: deficit capped at 25%, then floored at BMR", () => {
    const n = dailyNorm({ sex: "female", age: 30, heightCm: 165, weightKg: 60, gymPerWeek: 0, activity: "sedentary", goal: "cut", paceKgPerWeek: 1 });
    // bmr 1320.25, tdee 1584.3, 1584.3 - 396.1 = 1188.2 < bmr → 1320
    expect(n.bmr).toBe(1320);
    expect(n.kcal).toBe(1320);
  });

  test("bulk surplus capped at 15%", () => {
    // 2506 + min(550, 375.9) = 2881.9 → 2880
    expect(dailyNorm({ ...male, goal: "bulk" }).kcal).toBe(2880);
    expect(dailyNorm({ ...male, goal: "bulk", paceKgPerWeek: 0.25 }).kcal).toBe(2780); // 2506 + 275
  });

  test("maintain ignores pace, gym capped at 6", () => {
    expect(dailyNorm({ ...male, goal: "maintain", paceKgPerWeek: 5 }).kcal).toBe(2510);
    expect(activityFactor(7, "active")).toBe(activityFactor(6, "active"));
  });
});

describe("days", () => {
  test("day starts at 04:00 local", () => {
    expect(dayKey(new Date("2026-11-05T01:30:00Z"), "Asia/Nicosia")).toBe("2026-11-04"); // 03:30 local
    expect(dayKey(new Date("2026-11-05T02:30:00Z"), "Asia/Nicosia")).toBe("2026-11-05"); // 04:30 local
  });

  test("calendar helpers", () => {
    expect(weekdayIndex("2026-11-05")).toBe(3);
    expect(weekDays("2026-11-05")).toEqual([
      "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08",
    ]);
    expect(weekDays("2026-11-08")[0]).toBe("2026-11-02"); // Sunday belongs to the same week
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(localTime(new Date("2026-11-05T12:05:00Z"), "Europe/Berlin")).toBe("13:05");
  });
});

describe("norm range and day statuses", () => {
  const range = { min: 2000, max: 2200 };

  test("calculated range and custom input", () => {
    expect(calcRange(2140)).toEqual({ min: 2050, max: 2250 });
    expect(parseRange("2000-2200")).toEqual(range);
    expect(parseRange("2 000 – 2 200 ккал")).toEqual(range);
    expect(parseRange("2200–2000")).toEqual(range);
    expect(parseRange("2100")).toEqual({ min: 2050, max: 2150 });
    expect(parseRange("500")).toBeNull();
    expect(parseRange("abc")).toBeNull();
    expect(parseRange("1000-4000")).toBeNull(); // too wide to mean anything
  });

  test("statuses", () => {
    expect(dayStatus(2100, range)).toBe("ok");
    expect(dayStatus(1900, range)).toBe("ok"); // a bit under is fine
    expect(dayStatus(1600, range)).toBe("low"); // < 85% of the lower bound
    expect(dayStatus(2400, range)).toBe("over"); // ≤ +10%
    expect(dayStatus(2500, range)).toBe("high");
    expect(dayStatus(1200, range, true)).toBe("progress"); // today is not over yet
    expect(dayStatus(0, range)).toBe("empty");
  });

  test("week summary has no budget carry-over", () => {
    const w = weekSummary({
      today: "2026-11-05", range,
      eatenByDay: { "2026-11-03": 3400, "2026-11-04": 2100, "2026-11-05": 900 },
    });
    expect(w.days.map((d) => d.status)).toEqual(["empty", "high", "ok", "progress", "future", "future", "future"]);
    // today is not over yet, so it is not in the stats
    expect(w.loggedDays).toBe(2);
    expect(w.goodDays).toBe(1);
    expect(w.average).toBe(2750);
  });

  test("week balance counts from the nearest edge of the norm; today only when over", () => {
    const eaten = { "2026-11-02": 1500, "2026-11-03": 3400, "2026-11-04": 2100, "2026-11-05": 900 };
    const w = weekSummary({ today: "2026-11-05", range, eatenByDay: eaten });
    // −(2000−1500) + (3400−2200); Wednesday is inside the norm, Thursday is today and under it
    expect(weekBalance(w, range, "2026-11-05")).toBe(-500 + 1200);
    const over = weekSummary({ today: "2026-11-05", range, eatenByDay: { ...eaten, "2026-11-05": 2500 } });
    expect(weekBalance(over, range, "2026-11-05")).toBe(-500 + 1200 + 300);
  });
});

describe("time zone from the user's clock", () => {
  const winter = new Date("2026-11-05T20:05:00Z");
  const summer = new Date("2026-07-05T20:05:00Z");

  test("offsets", () => {
    expect(tzOffsetMinutes(winter, "Europe/Athens")).toBe(120);
    expect(tzOffsetMinutes(summer, "Europe/Athens")).toBe(180);
    expect(tzOffsetMinutes(winter, "Europe/Lisbon")).toBe(0);
  });

  test("picks a zone with the matching offset now", () => {
    expect(zoneFromLocalTime(winter, "22:05")).toBe("Europe/Athens"); // Cyprus in November
    expect(zoneFromLocalTime(winter, "21:07")).toBe("Europe/Berlin"); // a couple of minutes off is fine
    expect(zoneFromLocalTime(summer, "22:05")).toBe("Europe/Berlin"); // +2 in July is Central Europe
    expect(zoneFromLocalTime(winter, "20.05")).toBe("Europe/Lisbon");
    expect(zoneFromLocalTime(winter, "1:35")).not.toBeNull(); // +5:30, India — not Europe but still found
    expect(zoneFromLocalTime(winter, "abc")).toBeNull();
  });
});
