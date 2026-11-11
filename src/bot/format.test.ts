import { expect, test } from "bun:test";
import { mealCard, recipeCard } from "./format";
import { mealTotal, type Lang, type MealItem } from "./store";

const item = (label: string, grams: number, kcal: number): MealItem => ({
  label, name_en: label, state: "unknown", food_id: null, food_name: null,
  match: "manual", grams, grams_estimated: false,
  per100: { kcal, protein: 0, fat: 0, carbs: 0, fiber: 0 },
});

for (const lang of ["ru", "en"] as Lang[]) {
  const labels = lang === "ru" ? ["Огурец", "Курица", "Специи"] : ["Cucumber", "Chicken", "Spices"];
  const items = [item(labels[0], 80, 15), item(labels[1], 150, 110), item(labels[2], 2, 300)];
  const total = mealTotal(items);
  const kcal = lang === "ru" ? "ккал" : "kcal";
  const grams = lang === "ru" ? "г" : "g";

  test(`${lang}: meal cards keep low-calorie foods and spices in ingredient order`, () => {
    for (const kind of ["logged", "edited", "info"] as const) {
      for (const per100 of [false, true]) {
        const card = mealCard(lang, kind, items, total, "15:43", per100);
        expect(card).not.toMatch(/Мелочи|Small stuff/);
        expect([...card.matchAll(/<b>([^<]+)<\/b> · \d+ /g)].map((m) => m[1])).toEqual(labels);
        expect(card).toContain(`<b>${labels[0]}</b> · 80 ${grams}\n<code>${per100 ? 15 : 12} ${kcal}`);
        expect(card).toContain(`<b>${labels[2]}</b> · 2 ${grams}\n<code>${per100 ? 300 : 6} ${kcal}`);
        expect(card).toContain(`${lang === "ru" ? "Итого" : "Total"}: 183 ${kcal}`);
      }
    }
  });

  test(`${lang}: recipe cards show every ingredient's weight and calories in order`, () => {
    const card = recipeCard(lang, null, items, total, null);
    expect(card).not.toMatch(/Мелочи|Small stuff/);
    expect(card).toContain(`<b>183 ${kcal}</b>`);
    expect(card).toContain(
      `<blockquote expandable>${lang === "ru" ? "Состав (3):" : "Ingredients (3):"}\n` +
      `${labels[0]} · 80 ${grams} · 12 ${kcal}\n` +
      `${labels[1]} · 150 ${grams} · 165 ${kcal}\n` +
      `${labels[2]} · 2 ${grams} · 6 ${kcal}</blockquote>`,
    );
  });
}
