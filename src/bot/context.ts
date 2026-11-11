import { Context } from "grammy";
import type { User } from "./store";

/** Transports for newer Telegram update types supply the actor before the shared access gate. */
export class BotContext extends Context {
  user!: User;
  externalActor?: Context["from"];
  externalChat?: Context["chat"];
  override get from(): Context["from"] { return super.from ?? this.externalActor; }
  override get chat(): Context["chat"] { return super.chat ?? this.externalChat; }
}
