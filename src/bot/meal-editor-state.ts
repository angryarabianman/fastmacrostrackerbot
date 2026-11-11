import type { Product, UnitKey } from "../core/products";
import type { MacroBasis, MacroPatch, Quantity } from "./entry-values";
import type { Meal, MealItem } from "./store";

export type Input = "weight" | "quantity" | "piece" | "macros" | "add" | "portions";
export interface Session {
  kind: "meal_editor";
  target: { meal: number; day?: string } | { product: number };
  items: MealItem[];
  expected: string;
  revision: number;
  at: number;
  screen: "card" | "edit" | "item" | "macros" | "question" | "confirm" | "macro-confirm";
  per100: boolean;
  path: string;
  logCount: number;
  cardKind?: "logged" | "edited";
  surface?: { kind: "widget"; chat: number; message: number; page: number; retired?: boolean; retirementSynced?: boolean };
  input?: Input;
  basis?: MacroBasis;
  unit?: UnitKey;
  quantityDraft?: Quantity;
  macroDraft?: { patch: MacroPatch; item?: MealItem };
  sourceDraft?: MealItem;
  resume?: "quantity" | "macros" | "source";
  note?: string;
  undo?: MealItem[];
  undoProduct?: Product;
  deletedMeal?: Meal;
  deletedProduct?: Product;
  pendingProduct?: Omit<Product, "id" | "user_id" | "last_used">;
  recipeExpected?: string;
}

export const editorCallback = (id: number, s: Session, action: string, path?: string) =>
  `ux:${id}:${s.revision}:${action}${path === undefined ? "" : `:${path}`}`;
