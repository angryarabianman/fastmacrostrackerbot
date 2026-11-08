import { expect, test } from "bun:test";
import { measureOf } from "./store";

test("spoons and millilitres the user wrote", () => {
  expect(measureOf("две ложки кукурузы", "piece")).toBe("tbsp");
  expect(measureOf("2 ст.л. сметаны", null)).toBe("tbsp");
  expect(measureOf("ложка мёда", null)).toBe("tbsp");
  expect(measureOf("1 ч. л. сахара", "piece")).toBe("tsp");
  expect(measureOf("чайная ложка масла", null)).toBe("tsp");
  expect(measureOf("2 tbsp olive oil", null)).toBe("tbsp");
  expect(measureOf("a teaspoon of honey", null)).toBe("tsp");
  expect(measureOf("300мл молока", null)).toBe("ml");
  expect(measureOf("milk 200 ml", null)).toBe("ml");
});

test("no measure where there is none", () => {
  expect(measureOf("положила 2 яйца", "piece")).toBeNull(); // «положила» is no spoon
  expect(measureOf("2 мерные ложки протеина", "scoop")).toBeNull();
  expect(measureOf("мерная ложка протеина", null)).toBeNull();
  expect(measureOf("200г курицы", null)).toBeNull();
  expect(measureOf("5 млн", null)).toBeNull();
});
