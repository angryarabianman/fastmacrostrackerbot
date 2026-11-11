import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { bunSql } from "../local/bun-sql";
import { migrate, SCHEMA } from "./sql";
import { createStore } from "./store";

test("unit nutrition migration preserves legacy products and meals and can run twice", async () => {
  const db = new Database(":memory:"); const sql = bunSql(db);
  try {
    await sql.exec(SCHEMA.replace(/^  per_unit TEXT,.*\n/m, ""));
    const n = JSON.stringify({ kcal: 90, protein: 20, fat: 1, carbs: 0, fiber: 0 });
    await sql.run("INSERT INTO products (id,user_id,kind,name,name_norm,name_en,per100,state,units,estimated,last_used) VALUES (1,2,'food','Shrimp','shrimp','shrimp',?,'raw','[]',0,100)", n);
    await sql.run("INSERT INTO meals (id,user_id,day,created_at,text,items,kcal,protein,fat,carbs,fiber) VALUES (1,2,'2026-11-08',100,'shrimp','[]',135,30,1.5,0,0)");
    await migrate(sql); await migrate(sql);
    const store = createStore(sql); const p = (await store.getProduct(1))!;
    expect(p.per100!.kcal).toBe(90); expect(p.per_unit).toBeUndefined(); expect((await store.getMeal(1))!.total.kcal).toBe(135);
    await store.replaceProduct({ ...p, per_unit: { unit: "piece", values: p.per100! }, units: [{ key: "piece", grams: 30 }] });
    expect((await store.getProduct(1))!.per_unit?.values.kcal).toBe(90);
  } finally { db.close(); }
});

test("saving unit weight preserves per-unit values until new per-100-g values replace them", async () => {
  const db = new Database(":memory:"); const sql = bunSql(db);
  try {
    await migrate(sql);
    const store = createStore(sql);
    const values = { kcal: 90, protein: 20, fat: 1, carbs: 0, fiber: 0 };
    const template = { kind: "food" as const, name: "Shrimp", name_en: "shrimp", state: "raw" as const,
      base_per100: null, recipe: null, total_grams: null, estimated: false };
    const first = (await store.saveProduct(2, { ...template, per100: values,
      units: [{ key: "piece", grams: null }], per_unit: { unit: "piece", values } }, 100)).product;
    const weighed = (await store.saveProduct(2, { ...template, per100: null, units: [{ key: "piece", grams: 30 }] }, 200)).product;
    expect(weighed.id).toBe(first.id);
    expect(weighed.per_unit).toEqual({ unit: "piece", values });
    expect(weighed.per100!.kcal).toBeCloseTo(300);
    const replaced = (await store.saveProduct(2, { ...template, per100: values, units: [] }, 300)).product;
    expect(replaced.per_unit).toBeUndefined();
    expect(replaced.per100).toEqual(values);
    expect(replaced.units).toEqual([{ key: "piece", grams: 30 }]);
  } finally { db.close(); }
});

test("meal UI migration preserves existing users and meals, preferences and invitation history", async () => {
  const db = new Database(":memory:"); const sql = bunSql(db);
  try {
    await sql.exec(SCHEMA.replace(/^  meal_ui(?:_offer_at)? .+\n/gm, ""));
    await sql.run("INSERT INTO users (id,lang,status,created_at) VALUES (2,'en','approved',100)");
    await sql.run("INSERT INTO meals (user_id,day,created_at,text,items,kcal,protein,fat,carbs,fiber) VALUES (2,'2026-11-08',100,'shrimp','[]',135,30,1.5,0,0)");
    await migrate(sql); await migrate(sql);
    const store = createStore(sql), user = (await store.getUser(2))!;
    expect(user).toMatchObject({ lang: "en", status: "approved", meal_ui: null, meal_ui_offer_at: null });
    expect((await store.getMeal(1))!.total.kcal).toBe(135);
    await store.updateUser(2, { meal_ui: "widget", meal_ui_offer_at: 200 });
    await migrate(sql);
    expect(await store.getUser(2)).toMatchObject({ meal_ui: "widget", meal_ui_offer_at: 200 });
    expect(await store.claimMealUiOffer(2, 300)).toBe(false);
  } finally { db.close(); }
});
