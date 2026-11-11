import { InlineKeyboard } from "grammy";
import type { Product } from "../core/products";
import { esc, amountText, itemBlock, mealCard, num } from "./format";
import { texts } from "./i18n";
import { MACROS, unitNutrition, unitWeight, valuesIn } from "./entry-values";
import { itemAt, leaves, scaleItem } from "./meal-items";
import { mealTotal, type Meal, type User } from "./store";
import { editorCallback as cb, type Session } from "./meal-editor-state";

export interface MealProgress { eaten: number; min: number; max: number }
export type MealReply = (u: User, kind: "logged" | "edited", meal: Meal, per100?: boolean) => Promise<{
  text: string; keyboard: InlineKeyboard; progress?: MealProgress;
}>;
export interface EditorText { text: string; keyboard: InlineKeyboard }

/** Text presentation only; ownership, revisions and writes belong to the editor. */
export async function editorText(u: User, id: number, s: Session, value: Meal | Product | null, mealReply: MealReply): Promise<EditorText> {
    const t = texts(u.lang), e = t.editor;
    const kb = new InlineKeyboard();
    const b = (label: string, action: string, path?: string) => kb.text(label, cb(id, s, action, path)).row();
    const selected = itemAt(s.items, s.path);
    let body = "";
    if (s.screen === "card" && (s.deletedMeal || s.deletedProduct)) {
      body = t.deleted;
      if ("meal" in s.target && s.target.day) kb.text(t.toDay, `dv:day:${s.target.day}`).row();
      if ("product" in s.target) kb.text(e.listBack, "pr:list").row();
    } else if (s.screen === "macro-confirm") {
      const draft = s.macroDraft, changed = draft?.item;
      if (!draft || !changed || !selected) return { text: e.unavailable, keyboard: kb };
      const unit = s.unit ?? "piece", basis = s.basis ?? "per100";
      const values = valuesIn(changed, basis, unit)!;
      body = `<b>${esc(selected.label)} · ${e.checkMacros}</b>\n\n<b>${basis === "per100" ? e.per100 : e.perUnit(t.units[unit])}</b>\n` +
        e.values(num(u.lang, values.kcal, 1), num(u.lang, values.protein, 1), num(u.lang, values.fat, 1), num(u.lang, values.carbs, 1)) +
        `\n\n<b>${e.inAmount(amountText(u.lang, changed))}</b>\n` + itemBlock(u.lang, changed);
      const retained = MACROS.filter((key) => draft.patch[key] === undefined).map((key) => e.fields[key]);
      if (retained.length) body += `\n\n<i>${e.retained(retained.join(", "))}</i>`;
      body += `\n\n${e.macroPreview}`;
      kb.text(e.apply, cb(id, s, "apply-macros")).text(e.revise, cb(id, s, "revise-macros")).row();
      b(t.btnFixCancel, "cancel");
    } else if (s.screen === "item" || s.screen === "macros" || s.screen === "question" && selected && !["add", "portions"].includes(s.input ?? "")) {
      if (!selected) return { text: e.unavailable, keyboard: kb };
      const unit = s.unit ?? selected.unit ?? "piece";
      body = itemBlock(u.lang, selected);
      if (s.screen === "item") {
        const grams = unitWeight(selected, unit);
        if (grams) body += `\n${e.pieceWeight(t.units[unit], `${num(u.lang, grams, 2)} ${t.g}`)}`;
        if (value && "kind" in value && value.kind === "recipe") body += `\n\n<i>${e.editServing}</i>`;
      }
      if (s.screen === "question") {
        if (s.input === "macros") {
          const perUnit = s.basis === "per_unit";
          const current = valuesIn(selected, s.basis ?? "per100", unit);
          body = `<b>${esc(selected.label)} · ${perUnit ? e.perUnit(t.units[unit]) : e.per100}</b>\n\n` +
            (current ? e.values(num(u.lang, current.kcal, 1), num(u.lang, current.protein, 1), num(u.lang, current.fat, 1), num(u.lang, current.carbs, 1)) : e.needUnitWeight) + `\n\n${e.askMacros}`;
          kb.text(`${perUnit ? "" : "✓ "}${e.per100}`, cb(id, s, "basis-grams"))
            .text(`${perUnit ? "✓ " : ""}${e.perUnit(t.units[unit])}`, cb(id, s, "basis-unit")).row();
          for (const [i, a] of (selected.alternatives ?? []).entries()) if (a.product_id) b(t.btnByMine, "source", String(i));
        } else if (s.input === "piece") body = e.askPiece(esc(selected.label), t.units[unit]);
        else {
          const grams = unitWeight(selected, unit);
          body = `<b>${esc(selected.label)}</b>\n${e.currentAmount(amountText(u.lang, selected))}\n\n${e.askQuantity}`;
          if (grams) body += `\n${e.pieceWeight(t.units[unit], `${num(u.lang, grams, 2)} ${t.g}`)}`;
          b(e.unitWeight(t.units[unit]), "ask-piece");
        }
      } else {
        kb.text(e.macros, cb(id, s, "macros")).text(e.quantity, cb(id, s, "ask-quantity")).row();
        const single = leaves(s.items).length === 1;
        if (single) {
          if (!(value && "kind" in value && value.kind === "food")) b(e.add, "ask-add");
          if (s.items.length === 1 && s.items[0].components?.length) b(e.portions, "ask-portions");
        }
        kb.text(t.btnDelete, cb(id, s, "product" in s.target && value && "kind" in value && value.kind === "food" ? "delete-product" : "remove"))
          .text(t.back, cb(id, s, single ? "card" : "edit")).row();
      }
    } else if (s.screen === "confirm") {
      const parent = s.items[0];
      body = e.recipeQuestion(esc(parent.label));
      b(e.confirmRecipe, "confirm-recipe"); b(t.btnFixCancel, "card");
    } else {
      if (value && "items" in value) body = (await mealReply(u, s.cardKind ?? "edited", value, s.per100)).text;
      else if (value) {
        const items = s.items.map((i) => scaleItem(i, s.screen === "edit" ? 1 : s.logCount));
        body = `<i>${value.kind === "recipe" ? e.savedTitle : t.savedMark}</i>\n\n` +
          mealCard(u.lang, "info", items, mealTotal(items), undefined, s.per100).replace(/^🔎 <b>[^\n]+<\/b>\n\n/, "");
      }
      if (s.screen === "edit") {
        if (value && "kind" in value && value.kind === "recipe") body += `\n\n<i>${e.editServing}</i>`;
        body += `\n\n<b>${e.editTitle}</b>`;
        for (const x of leaves(s.items)) b(`${x.item.label} · ${amountText(u.lang, x.item)}`, "item", x.path);
        if (!(value && "kind" in value && value.kind === "food")) b(e.add, "ask-add");
        if (s.items.length === 1 && s.items[0].components?.length) b(e.portions, "ask-portions");
        b(t.back, "card");
      } else if (s.screen !== "question") {
        if ("product" in s.target && value && "kind" in value && value.kind === "recipe") {
          b(e.logPortions(num(u.lang, s.logCount, 2)), "log");
          if ("kind" in value && value.kind === "recipe") b(e.portions, "ask-portions");
        }
        b(t.btnEdit, "edit");
        if ("meal" in s.target) b(t.btnDelete, "delete");
        else b(t.btnDelete, "delete-product");
        b(s.per100 ? e.perAmount : e.per100, "view");
        if ("meal" in s.target && s.items.length > 1) kb.text(t.btnSaveDish, `rc:${s.target.meal}`).row();
        if (s.items.length === 1 && s.items[0].components?.length && "meal" in s.target) b(e.updateRecipe, "update-recipe");
        if ("meal" in s.target && s.target.day) kb.text(t.toDay, `dv:day:${s.target.day}`).row();
        if ("product" in s.target) kb.text(e.listBack, "pr:list").row();
      }
    }
    if (s.screen === "question") {
      if (s.input === "add" || s.input === "portions") body += `\n\n${s.input === "add" ? e.askAdd : e.askAmount}`;
      b(s.input === "add" || s.input === "portions" ? t.btnFixCancel : t.back, "cancel");
    }
    if (s.note) body += `\n\n${esc(s.note)}`;
    if (s.undo) b(e.undo, "undo");
    if (s.pendingProduct) {
      body += `\n\n<b>${t.saveQuestion(esc(s.pendingProduct.name))}</b>`;
      b(t.btnRemember, "remember"); b(t.btnOnlyNow, "only");
    }
    return { text: body, keyboard: kb };
}
