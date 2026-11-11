import { InlineKeyboard } from "grammy";
import { localTime } from "../../core/days";
import { amountText, esc, mealOf, num } from "../format";
import { valuesIn } from "../entry-values";
import { texts } from "../i18n";
import { itemAt, leaves } from "../meal-items";
import { editorCallback, type Session } from "../meal-editor-state";
import type { EditorFrame } from "../meal-presentation";
import type { MealProgress } from "../meal-editor-text";
import { itemTotal, type Meal, type User } from "../store";
import type { Nutrients } from "../../core/types";

export type WidgetButton = [label: string, command: string];
export type WidgetRow = [path: string, label: string, amount: string, kcal: number, protein: number, fat: number, carbs: number];
export const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export const numbers = (n: Nutrients) => [Math.round(n.kcal), ...[n.protein, n.fat, n.carbs].map(x => Math.round(x * 10) / 10)];

/** Telegram replies contain visible caption text, without our formatting tags. Decode after stripping tags. */
export function widgetCaptionText(html: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
  return html.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#\d+|#x[\da-f]+);/gi, (entity, code: string) => {
    if (code[0] !== "#") return entities[code] ?? entity;
    const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

/** Six is a target, not a protocol limit; exceptionally long labels also have to fit Telegram's byte budget. */
export function widgetPages(user: User, s: Session): WidgetRow[][] {
  const pages: WidgetRow[][] = [[]];
  for (const { path, item } of leaves(s.items)) {
    const values = s.per100 && item.unit_grams_known !== false ? item.per100 : itemTotal(item);
    const approximate = item.approx || item.match === "estimate" || item.match === "none";
    const row = [path, `${s.per100 && item.unit_grams_known === false ? "† " : ""}${approximate ? "≈ " : ""}${item.label}`, amountText(user.lang, item), ...numbers(values)] as WidgetRow;
    let page = pages[pages.length - 1];
    // Reserve 200 bytes for totals, revision and pagination, including large session revisions.
    if (page.length && (page.length === 6 || jsonBytes([...page, row]) > 824)) { page = []; pages.push(page); }
    page.push(row);
  }
  return pages;
}

export function widgetState(user: User, frame: EditorFrame, progress?: MealProgress) {
  const { id, session: s } = frame, meal = frame.value as Meal, t = texts(user.lang), e = t.editor;
  const pages = s.deletedMeal ? [[]] : widgetPages(user, s);
  let page = Math.max(0, Math.min(s.surface?.page ?? 0, pages.length - 1));
  const active = ["item", "macros", "question", "macro-confirm"].includes(s.screen) && !["add", "portions"].includes(s.input ?? "");
  if (active) { const index = pages.findIndex(p => p.some(row => row[0] === s.path)); if (index >= 0) page = index; }
  if (s.surface) s.surface.page = page;
  const b = (label: string, action: string, path?: string): WidgetButton => [label, editorCallback(id, s, action, path)];
  const buttons: WidgetButton[] = frame.view.keyboard.inline_keyboard.flat().flatMap(x => "callback_data" in x ? [[x.text, x.callback_data] as WidgetButton] : []);
  const selected = active ? s.path : null;
  const actions = selected ? buttons.filter(x => !/:(undo|remember|only|ask-add|ask-portions|update-recipe)$/.test(x[1])) : [];
  if (s.screen === "item") actions.sort((a, b) => Number(b[1].endsWith(":ask-quantity")) - Number(a[1].endsWith(":ask-quantity")));
  const footer: WidgetButton[] = s.pendingProduct ? buttons.filter(b => /:(remember|only|undo)$/.test(b[1])) : s.screen === "confirm" ? buttons : [];
  if (s.deletedMeal && s.undo) footer.push(b(e.undo, "undo"));
  if (!selected && !footer.length && !s.deletedMeal && s.screen !== "question") footer.push(b(e.add, "ask-add"));
  if (s.screen === "question" && !selected) footer.push(...buttons);
  const menu: WidgetButton[] = [];
  if (!s.deletedMeal) {
    menu.push(b(t.btnDelete, "delete"));
    if (s.items.length > 1) menu.push(b(t.btnSaveDish, "save-meal"));
    if (s.items.length === 1 && s.items[0].components?.length) {
      menu.push(b(e.portions, "ask-portions"), b(e.updateRecipe, "update-recipe"));
    }
  }
  if (s.undo) menu.push(b(e.undo, "undo"));
  if (s.target && "day" in s.target && s.target.day) menu.push(b(t.toDay, "day"));
  const keyboard = new InlineKeyboard();
  const row = (...controls: WidgetButton[]) => {
    for (const [label, command] of controls) keyboard.text(label, command);
    if (controls.length) keyboard.row();
  };
  // Meal actions stay outside the HTML height budget, including while an ingredient is selected.
  if (s.pendingProduct || s.screen === "confirm" || s.screen === "question" && !selected) {
    row(...footer.filter(x => !x[1].endsWith(":undo")));
  }
  if (!s.deletedMeal) {
    row(b(e.add, "ask-add"), b(s.per100 ? t.widget.perAmount : t.widget.per100, "view"));
    row(...(s.items.length > 1 ? [b(t.widget.saveMeal, "save-meal")] : []), b(t.widget.deleteMeal, "delete"));
    if (s.items.length === 1 && s.items[0].components?.length) {
      row(b(e.portions, "ask-portions")); row(b(e.updateRecipe, "update-recipe"));
    }
  }
  if (s.undo) row(b(e.undo, "undo"));
  if ("day" in s.target && s.target.day) row(b(t.toDay, "day"));
  const time = localTime(new Date(meal.created_at), user.tz), part = mealOf(time);
  const title = s.deletedMeal ? t.deleted : `${part.icon} ${s.cardKind === "edited" ? t.edited(t.meal[part.key]) : t.logged(t.meal[part.key])} · ${time}`;
  const before = pages.slice(0, page).reduce((n, p) => n + p.length, 0);
  const chat = { r: s.revision, i: pages[page], t: s.deletedMeal ? [0, 0, 0, 0] : numbers(meal.total), p: page, n: pages.length,
    c: leaves(s.items).length, b: before + 1, e: before + pages[page].length, v: s.per100,
    d: progress && !s.deletedMeal ? [progress.eaten, progress.min, progress.max].map(Math.round) : undefined };
  const shared = { r: s.revision, h: title, c: `ux:${id}:${s.revision}:`, s: selected, k: s.screen,
    a: actions, f: footer, g: menu, v: b(s.per100 ? t.widget.perAmount : t.widget.per100, "view") };
  if (jsonBytes(chat) > 1024 || jsonBytes(shared) > 1024) return;
  // f/g/v are retained for already-sent immutable templates; new HTML renders no meal controls.
  return { chat: JSON.stringify(chat), public: JSON.stringify(shared), title, keyboard };
}

/** Only chat-input instructions and notices belong below the card; nutrition is rendered inside it. */
export function widgetCaption(user: User, s: Session) {
  const t = texts(user.lang), e = t.editor, item = itemAt(s.items, s.path), unit = s.unit ?? item?.unit ?? "piece";
  let caption = "";
  if (s.screen === "question") {
    if (s.input === "macros") caption = `${s.basis === "per_unit" ? e.perUnit(t.units[unit]) : e.per100}\n${e.askMacros}`;
    else if (s.input === "quantity" || s.input === "weight") caption = e.askQuantity;
    else if (s.input === "piece") caption = e.askPiece(esc(item?.label ?? ""), t.units[unit]);
    else caption = s.input === "add" ? e.askAdd : e.askAmount;
  }
  if (s.screen === "macro-confirm" && s.macroDraft?.item) {
    const values = valuesIn(s.macroDraft.item, s.basis ?? "per100", unit)!;
    caption = `<b>${e.checkMacros} · ${s.basis === "per_unit" ? e.perUnit(t.units[unit]) : e.per100}</b>\n` +
      e.values(num(user.lang, values.kcal, 1), num(user.lang, values.protein, 1), num(user.lang, values.fat, 1), num(user.lang, values.carbs, 1)) + `\n\n${e.macroPreview}`;
  }
  if (s.screen === "confirm") caption = e.recipeQuestion(esc(s.items[0].label));
  if (s.deletedMeal) caption = t.deleted;
  if (s.per100 && leaves(s.items).some(x => x.item.unit_grams_known === false)) caption += `\n\n† ${e.noPer100}`;
  if (s.note) caption += `\n\n${esc(s.note)}`;
  if (s.pendingProduct) caption += `\n\n${t.saveQuestion(esc(s.pendingProduct.name))}`;
  caption = caption.trim();
  return caption.length <= 1024 ? caption : undefined;
}
