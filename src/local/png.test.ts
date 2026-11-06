import { expect, test } from "bun:test";
import { weekSummary } from "../core/week";
import type { Norm } from "../core/norms";
import { weekSvg } from "../bot/week-image";
import { renderPng } from "./png";

test("the week picture renders to a PNG at twice its SVG size", async () => {
  const range = { min: 2550, max: 2800 };
  const totals = { "2026-11-05": { kcal: 3404, protein: 352, fat: 83, carbs: 293 } };
  const week = weekSummary({ today: "2026-11-06", range, eatenByDay: { "2026-11-05": 3404 } });
  const svg = weekSvg({ lang: "ru", today: "2026-11-06", week, totals, norm: { protein: 144, fat: 72 } as Norm, range }, "dark");
  const png = await renderPng(svg);
  expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  const view = new DataView(png.buffer, png.byteOffset);
  expect(view.getUint32(16)).toBe(1200); // IHDR width
});
