import type { Context, InlineKeyboard } from "grammy";

/** Ingredient blocks are separated by blank lines, so pagination keeps Telegram HTML tags intact. */
export async function sendCard(ctx: Context, body: string, keyboard: InlineKeyboard, edit = false) {
  const pages: string[] = [];
  let page = "";
  for (const block of body.split("\n\n")) {
    if (page && page.length + block.length + 2 > 3800) { pages.push(page); page = ""; }
    page += (page ? "\n\n" : "") + block;
  }
  pages.push(page);
  let lastMessage: Awaited<ReturnType<Context["reply"]>> | undefined;
  for (const [i, text] of pages.entries()) {
    const options = { parse_mode: "HTML" as const, reply_markup: i === pages.length - 1 ? keyboard : undefined };
    const message = edit && i === 0 ? await ctx.editMessageText(text, options) : await ctx.reply(text, options);
    if (typeof message === "object" && "text" in message) lastMessage = message;
  }
  return lastMessage;
}
