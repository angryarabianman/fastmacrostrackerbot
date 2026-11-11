# KBJU bot — guide for agents

A Telegram bot that counts calories and macros (КБЖУ) from free text: «200г сырой курицы + орзо 50г в сыром виде».
Users: the owner (a gym-goer in Cyprus) and friends across Europe; the bot speaks Russian and English.
The owner writes in Russian — answer in Russian. Code, comments and all docs are in English; Russian appears only as
quoted data — what users type («гречка 200г») and exact UI strings («Считать по общей базе»), which must stay verbatim.
User-facing texts live in `src/bot/i18n.ts` (ru + en).

Status (2026-11-06): the bot runs locally on the owner's machine with long polling. Done: recognition, onboarding and
norms, today/week views (meals open and delete from /today), own products and dishes, label values typed with the
food, pasted recipes, European food tables, usage stats for the admin (hidden `/stats`). Next: photo input (barcode →
Open Food Facts, else reading the label with a vision model; 10 photos a day), deploy to Cloudflare Workers + D1,
then a Telegram Mini App.

## Commands

```bash
bun install
bun test                        # all unit and scenario tests: free, no network, ~1 s
bunx tsc --noEmit -p .          # type check
bun run bot                     # the bot (needs .env); the OWNER runs it in their terminal — see "Never" below
bun run try "гречка 200г"       # one phrase through the pipeline (one model call pair)
bun run try --search "chicken breast raw"   # database search only, no model
bun run eval                    # 82 phrases on the free model, $0
bun run eval --cases chicken-orzo,recipe-cinnabon      # a subset
bun run eval:saved              # saved products and dishes with typos, free
bun run eval:labels             # reading label values from casual text, free
bun run oracle                  # checks eval/cases.json against the database, no model
bun run build:db                # rebuilds data/foods.sqlite from the source tables (downloads ~210 MB once)
```

A non-free model in any eval needs `--paid` — and the owner's OK first (see Money).

## Layout

- `src/core/` — recognition, nutrition math, norms, days and weeks. No Bun or Node APIs: it moves to Cloudflare Workers as is.
  - `recognize.ts` — the pipeline (below); `prompts.ts` — all model prompts and JSON schemas; `llm.ts` — OpenRouter client,
    model specs `model@reasoning#mode`, fallback chains `a+b`; `products.ts` — own products, units, dishes, dry→cooked;
    `product-info.ts` — label values from free text; `food-repo.ts` — search ranking; `text.ts` — loose word matching.
- `src/bot/` — the Telegram bot (grammY): `app.ts` handlers, `format.ts` message layout, `i18n.ts` texts (ru + en),
  `store.ts` data access, `sql.ts` schema and migrations, `onboarding.ts`, `edits.ts` («курица была 250»),
  `stats.ts` the admin's `/stats` (hidden: never in the command menu or /help; message text is kept only for problems),
  `week-image.ts` the /week picture as SVG plus its caption (light and dark backgrounds, the user's choice is stored).
  Meal edits live in `meal-editor.ts`; session types in `meal-editor-state.ts`, text rendering in `meal-editor-text.ts`,
  and the optional presentation contract in `meal-presentation.ts`. `meal-widget/` implements the widget experiment
  and `meal-widget/preferences.ts` owns per-user display choices and the one-time invitation. Its specification,
  protocol and removal procedure are in `docs/meal-ui.md`.
  `processing.ts` supplies transient slow-processing feedback and typing renewal; it must never block calculations
  or leave a delayed progress notice after the result.
- `src/local/` — running on this machine: bun:sqlite adapter, `bot-local.ts`, `refresh-foods.ts`, `png.ts` (SVG → PNG with
  resvg-wasm and the Inter font from `assets/fonts/`; ~40 ms a picture). On Cloudflare's free plan (10 ms CPU a request)
  the picture will not fit: without `renderPng` the bot sends /week as text.
- `scripts/build-food-db.ts` — builds `data/foods.sqlite`; `scripts/try.ts`.
- `eval/` — model evals: `cases.json` (phrases with expected results), `score.ts`, `run.ts`, `saved-run.ts`,
  `product-run.ts`, `args.ts` (flags and the paid guard). Results go to `eval/results/` (not in git).
- `data/foods.sqlite` — the food database (in git, 2 MB). `data/bot.sqlite` — the bot's live data (users, meals): never in git, never delete.

## How recognition works

1. **parse** (model): intent (`log`, `info`, `edit_last`, `weight`, `save_product`, `save_recipe`, `recipe`, `other`) and
   items: label in the user's language, English name, 1–3 search queries, state, grams, count × unit, saved dish name.
2. **search** (code): SQLite FTS5 over English names of all tables, re-ranked; 6–12 candidates per item.
3. **pick** (model): one candidate per item, or a saved product of the user, or an estimate per 100 g if nothing fits.
4. **code** does every number: grams × per 100 g, units, dry→cooked ratios, totals. The model never computes values.

## Product rules — agreed with the owner, do not change without asking

- **Grains and pasta are dry by default, with or without a weight.** Grains, rice, pasta, oats and dried legumes always
  mean dry food unless the user explicitly says otherwise. This also applies to a bare food name, a plate or a serving:
  missing weight never implies cooked food, and an estimated portion uses dry weight. Explicit cooked/boiled state wins.
  Meat, poultry, fish and seafood with a written weight and no state are raw («куриная грудка 200г», «фарш 150г»);
  unweighed meat/fish portions, such as a steak in a restaurant, are cooked portions. Canned and ready foods stay as sold.
- **Food tables:** CoFID (UK) first, then CIQUAL (France), then USDA only for what they lack. CIQUAL's English names are
  translations: the pick step also gets the French original (`fr`). Known traps are renamed in the build script (CIQUAL
  "fresh cream cheese" is fromage blanc = quark; CoFID dry grains get ", dry"). Carbs are stored net of fiber.
- **Saved products and dishes:** the model decides which saved item a phrase means (it sees all of them); code never
  guesses by spelling, it only vetoes clear misses (`plausiblySame` in `recognize.ts`). One saved product per food: a new
  one replaces the old. After label values are typed the bot asks «Сохранить это для «X» на будущее?»; switching an entry
  is «Считать по общей базе» / «Считать по моим данным».
- **Recipes** (a pasted recipe) are never logged on their own: the bot shows the whole batch, asks how many servings it
  made, saves the dish per serving and offers to log some. A serving's kcal are exact even if nobody weighs it.
- **Spices** are one item «Специи». All foods, including low-calorie ingredients, are shown in their original order
  without a separate group for small items.
- **Norm** is a range, the same every day (±5 % on a 50 kcal grid, or the user's own). The day starts at 4 am local time.
  There are no free or cheat days (they were removed on purpose).
- **Telegram formatting:** HTML only; no `<pre>` (Telegram shows it as a code block with a copy button). Emoji are chosen
  by code only: the meal by time of day 🍳🍲🍝🌙, fixed section icons, day statuses — never per food.
- **/week is a picture** drawn by code: kcal bars from zero against the norm band (over the norm, only the surplus on
  top is coloured; the part up to the norm stays green), a protein/fat/carbs grid per day (protein above
  its target is fine, today is never "short" until it ends). It must read in the chat preview without opening: wider
  than tall (Telegram for Android crops taller photos), no text under 18 of its 600 units (~330 points on a phone).
  The week's surplus in kcal (never in kg), the exact norm, targets, every day and the average go in the caption as
  text (days and average in an expandable quote, so they can be copied).
  A button switches light/dark; the choice is remembered.
- **Onboarding:** the time-zone question (by the user's current clock time) stays as it is.
- **Access:** a new user waits for the admin's approval; per-user limits per day and per minute.

## Money

- Budget: about $1 a month for the whole bot. Total OpenRouter spend so far: ~$2.15 (mostly model comparisons).
- **Ask the owner before any run that can cost money**, with the expected cost; afterwards report the actual spend from
  `https://openrouter.ai/api/v1/key` (`data.usage`), not the sum of `usage.cost` — failed requests are billed too.
- The free model allows 1 000 requests a day for the whole account, shared with the running bot. A full `bun run eval`
  takes ~150 of them; don't run evals in loops. When the free limit is gone, the bot falls back to paid DeepSeek.

## Never

- Never write, print or commit API keys or tokens. `.env` is the owner's; they paste keys themselves.
- Never start the bot yourself while the owner runs it: two instances with one token break each other. After a change,
  tell the owner to restart it (`Ctrl-C`, `bun run bot`).
- Never edit the owner's shell profile (`~/.zshrc` etc.).
- Never change git identity or push anywhere but the owner's personal GitHub (see Git).

## Making changes

- **Meal UI experiment:** `KBJU_MEAL_UI=text` is the default kill switch; `widget` enables user-selectable native HTML
  meal cards. Users choose in `/profile`; `users.meal_ui` stores an explicit choice. A null preference keeps every user,
  including the admin, on text. The flag enables availability only; never opt anyone in automatically.
  `meal_ui_offer_at` atomically records the first invitation
  attempt before a successful food result; never send it again after restart or on non-food messages.
  Admin status must not suppress this invitation; only an explicit choice or prior attempt does.
  Keep widget markup, preferences, state encoding and new Bot API SDK casts inside `src/bot/meal-widget/`.
  Widget actions must use the shared editor's ownership/revision checks and nutrition operations, never duplicate them
  in browser code. Keep nutrition visible before selection; hide only actions. Text entry stays in ordinary chat.
  General meal actions use native inline buttons below the widget and stay visible during ingredient editing.
  HTML contains ingredient editing only; keep the total, macros and daily progress visible in every active state.
  Native widget callbacks must pass the same message-binding, preference and retirement checks as widget queries.
  Display mode changes belong only in `/profile`; never add a text-mode switch to widgets. Handle already-sent legacy
  buttons safely: transition once, then ignore retired widget queries without resetting text-editor input or sending cards.
  Test per-user switching, one-time offers, text mode, widget mode, API fallback and old widget queries after disabling
  the flag. User preference migrations are additive; disabling the flag preserves choices and meal data.
  New HTML only applies to newly sent widgets. Never start polling to check the UI; the owner does the Telegram check.

- **Every behaviour change gets a test.** Unit tests next to the code in `src/core/*.test.ts`; whole-bot scenarios in
  `src/bot/bot.test.ts` (fake Telegram API, scripted model — add the parser output for new phrases to `SCRIPT`).
- **A change to prompts or recognition gets eval cases** in `eval/cases.json` (or the saved/label sets) and a free eval
  run before and after. Prompts are long, and a fix for one case has broken others before (92 % → 82 % once): compare the
  whole set, not only the new cases. Never copy an eval phrase into a prompt example.
- **A user's complaint about how a message was understood becomes an eval case with their exact words**, even when
  the fix is in code only: wrong food, grams, units, intent, or a model answer the code then mapped wrongly (once
  «1 шт = 23 г» typed for «4 ломтика» kept the guessed slice weight). The eval misses such phrases until someone hits them.
  Complaints that have nothing to do with reading text (a broken button, a crash, a slow reply) get a test, not an eval case.
- Before you call it done: `bun test`, `bunx tsc --noEmit -p .`, and the free eval when the model's work changed.
- Food database: change `scripts/build-food-db.ts`, run `bun run build:db`, commit `data/foods.sqlite`. The bot replaces
  its copy of the foods at the next start (`food_meta.built_at`) and clears the shared alias cache.
- Bot database schema: `SCHEMA` and `ADDED_COLUMNS` in `src/bot/sql.ts`; `migrate()` must keep existing data.
- User texts: both languages in `i18n.ts`. Keep them short and concrete; the owner cares about clear button labels.
- Style: small functions, comments that say why, no new dependencies without a reason. TypeScript strict, Bun.

## Model choice

Default: `nvidia/nemotron-3.5-super-vl:free@off`, falling back to `deepseek/deepseek-v4.1-flash@off` after 10 s or an
error (90 s for long inputs such as recipes). Change with `KBJU_MODEL`. Last results (2026-11-06): Nemotron 92 % of the
then 63 phrases at $0, p50 2.7 s; DeepSeek 89 % at ~$0.44 per 1 000 messages. A comparison of seven paid models is in
`README.md`.

## Git

The repository belongs to the owner's personal account: commits are made as `angryarabianman <londonboy.ilya@gmail.com>`
(set in this repository's `.git/config`). The remote is `git@github.com:angryarabianman/fastmacrostrackerbot.git`: the default SSH
key of this machine signs in as `angryarabianman`. The machine's global git identity and the `gh` CLI login are the owner's
WORK account — never use `gh` for this repository, never change the local identity, never push to another remote.
Commit or push only when the owner asks. Commit messages are in English.
