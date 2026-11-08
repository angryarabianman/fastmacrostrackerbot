// The admin's hidden /stats: what each user does with the bot, and where it failed them.
import { esc } from "./format";
import { texts } from "./i18n";
import type { Lang, StatEvent, User } from "./store";

export const STATS_DAYS = 7;
/** Older events are deleted: the stats look a week back, the rest is only for a closer look at a problem. */
export const KEEP_EVENTS_DAYS = 60;
const MAX_PROBLEMS = 10;
const MAX_TEXT = 200;
const BEFORE_STEPS = 3;

/** Features worth noticing when someone never touches them. */
const FEATURES = ["/today", "/week", "/products", "dv", "meal:edit", "editor:ask-quantity", "editor:macros", "editor:ask-add", "rc", "editor:remember", "info", "save_product", "recipe"];

/**
 * "meal:del:12" → "meal:del", "dv:12:2026-11-06" → "dv": ids, days and flags say nothing about what was used.
 * Profile buttons are one "pf": which field was edited does not matter here.
 */
export function buttonName(data: string): string {
  if (data.startsWith("ux:")) return `editor:${data.split(":")[3]}`;
  if (data.startsWith("pf:")) return "pf";
  return data.split(":").filter((p) => !/^\d+$/.test(p) && !/^\d{4}-\d{2}-\d{2}$/.test(p) && p !== "x").join(":");
}

const userName = (u: User | undefined, id: number) => esc(u?.first_name ?? (u?.username ? `@${u.username}` : `id ${id}`));

function counts(events: StatEvent[]): [string, number][] {
  const m = new Map<string, number>();
  for (const e of events) m.set(e.name, (m.get(e.name) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
}

export function statsView(lang: Lang, events: StatEvent[], users: User[], tz: string): string {
  const t = texts(lang).stats;
  if (!events.length) return t.none;
  const name = (n: string) => esc(t.names[n] ?? n);
  const list = (xs: [string, number][]) => xs.map(([n, k]) => `${name(n)} ${k}`).join(" · ");
  const byId = new Map(users.map((u) => [u.id, u]));
  const lines = [t.title(STATS_DAYS)];

  for (const id of [...new Set(events.map((e) => e.user_id))]) {
    const mine = events.filter((e) => e.user_id === id);
    const msgs = mine.filter((e) => e.kind === "msg");
    const actions = mine.filter((e) => e.kind === "cmd" || e.kind === "btn");
    const used = new Set(mine.map((e) => e.name));
    const unused = FEATURES.filter((f) => !used.has(f));
    lines.push("", `<b>${userName(byId.get(id), id)}</b>: ${t.messages(msgs.length)}${msgs.length ? ` — ${list(counts(msgs))}` : ""}`);
    if (actions.length) lines.push(`${t.actions}: ${list(counts(actions))}`);
    if (unused.length) lines.push(`<i>${t.unused}: ${unused.map(name).join(", ")}</i>`);
  }

  const problems = events.filter((e) => e.kind === "problem");
  if (problems.length) {
    const when = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", {
      timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    lines.push("", t.problems(problems.length));
    for (const p of problems.slice(-MAX_PROBLEMS)) {
      const text = p.text ? `: «${esc(p.text.length > MAX_TEXT ? `${p.text.slice(0, MAX_TEXT)}…` : p.text)}»` : "";
      lines.push(`• ${userName(byId.get(p.user_id), p.user_id)} · ${when.format(p.at)} · ${name(p.name)}${text}`);
      // the user's last few steps before it, so the problem can be read in context
      const steps = events.filter((e) => e.user_id === p.user_id && e.id < p.id && e.kind !== "problem").slice(-BEFORE_STEPS);
      if (steps.length) lines.push(`   <i>${t.before}: ${steps.map((e) => name(e.name)).join(" → ")}</i>`);
    }
  }
  return lines.join("\n");
}
