import { describe, expect, test } from "bun:test";
import type { Norm } from "../core/norms";
import { weekSummary } from "../core/week";
import { balanceLine, macroState, weekCaption, weekSpan, weekSvg, type WeekData } from "./week-image";
import type { DayTotal, Lang } from "./store";

const range = { min: 2550, max: 2800 };
const norm = { kcal: 2675, protein: 144, fat: 72 } as Norm;

function data(totals: Record<string, DayTotal>, today = "2026-11-06", lang: Lang = "ru"): WeekData {
  const eatenByDay = Object.fromEntries(Object.entries(totals).map(([d, t]) => [d, t.kcal]));
  return { lang, today, week: weekSummary({ today, range, eatenByDay }), totals, norm, range };
}

const THU_FRI = {
  "2026-11-05": { kcal: 3404, protein: 352, fat: 83, carbs: 293 },
  "2026-11-06": { kcal: 4318, protein: 226, fat: 225, carbs: 327 },
};

describe("week picture", () => {
  test("macro colours: more protein is fine, fat and carbs are flagged both ways, today is never short yet", () => {
    expect(macroState(0, 352, 144, true)).toBe("good");
    expect(macroState(0, 100, 144, true)).toBe("under");
    expect(macroState(0, 100, 144, false)).toBe("neutral");
    expect(macroState(1, 225, 72, false)).toBe("over");
    expect(macroState(1, 83, 72, true)).toBe("good");
    expect(macroState(2, 200, 363, true)).toBe("under");
  });

  test("week span within a month and across two", () => {
    expect(weekSpan("ru", data({}).week)).toBe("2–8 ноября");
    expect(weekSpan("en", data({}, "2026-11-06", "en").week)).toBe("2–8 November");
    expect(weekSpan("ru", data({}, "2026-11-01").week)).toBe("26 октября – 1 ноября");
  });

  test("the headline: surplus or deficit in kcal (no kilograms), all on target, empty weeks", () => {
    expect(balanceLine(data(THU_FRI))).toBe("+2 122 ккал сверх нормы");
    expect(balanceLine(data({ "2026-11-05": { kcal: 2900, protein: 150, fat: 70, carbs: 360 } }))).toBe("+100 ккал сверх нормы");
    expect(balanceLine(data({ "2026-11-05": { kcal: 2600, protein: 150, fat: 70, carbs: 360 } }))).toBe("Все дни в норме");
    expect(balanceLine(data({}))).toBe("На этой неделе пока нет записей");
  });

  test("the SVG has every logged number and no broken values", () => {
    for (const theme of ["light", "dark"] as const) {
      const svg = weekSvg(data(THU_FRI), theme);
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      for (const n of ["3 404", "4 318", ">352<", ">225<", "Неделя · 2–8 ноября"]) expect(svg).toContain(n);
      // wider than tall: Telegram for Android crops taller photos in the chat preview
      const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/)!;
      expect(Number(w) / Number(h)).toBeGreaterThan(1.2);
      // nothing below 18: Telegram shows the photo at about half its width in a phone chat
      for (const size of svg.matchAll(/font-size="(\d+)"/g)) expect(Number(size[1])).toBeGreaterThanOrEqual(18);
    }
    expect(weekSvg(data({}), "dark")).not.toMatch(/NaN|undefined|Infinity/);
  });

  test("a full week fits the caption limit and stays copyable text", () => {
    const full = Object.fromEntries(
      ["02", "03", "04", "05", "06", "07", "08"].map((d) => [`2026-11-${d}`, { kcal: 12345, protein: 345, fat: 234, carbs: 567 }]),
    );
    const caption = weekCaption(data(full, "2026-11-08"));
    expect(caption.length).toBeLessThan(1024);
    expect(caption.match(/ккал · Б/g)).toHaveLength(9); // the norm, seven days and the average
    expect(caption).toContain("В среднем за 6 дней: 12 345 ккал");
  });
});
