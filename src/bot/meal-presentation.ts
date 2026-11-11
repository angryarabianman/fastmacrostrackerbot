import type { Bot } from "grammy";
import type { Product } from "../core/products";
import type { BotContext } from "./context";
import type { Session } from "./meal-editor-state";
import type { EditorText } from "./meal-editor-text";
import type { Meal, User } from "./store";

export interface EditorMessage { message_id: number; text?: string; caption?: string }
export interface EditorFrame { id: number; session: Session; value: Meal | Product | null; view: EditorText }
export interface EditorActions {
  run(ctx: BotContext, id: number, revision: number, action: string, path?: string): Promise<unknown>;
}

/** Optional presentation; returning undefined preserves the text renderer. */
export interface EditorPresentation {
  enabled(user: User): boolean;
  render(ctx: BotContext, frame: EditorFrame): Promise<EditorMessage | undefined>;
  retire?(ctx: BotContext, id: number, session: Session): Promise<void>;
  install(bot: Bot<BotContext>, actions: EditorActions): void;
}
