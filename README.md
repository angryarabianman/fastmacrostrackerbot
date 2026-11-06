# KBJU bot (fastmacrostrackerbot)

A Telegram bot that counts calories, protein, fat and carbs (КБЖУ) from plain text:
«200г сырой курицы + орзо 50г в сыром виде», «тарелка гречки», «мой коктейль». For the owner and friends across Europe.

The model only parses the text and picks a food from the database matches — code computes every number.

Project rules, architecture and how to make changes: [AGENTS.md](AGENTS.md).

## Features

- **Logging food in free text**, Russian or English, typos included. A card with macros per food and the day's total.
  Small items (spices, onion, garlic) share one line «Мелочи».
- **Questions without logging:** «сколько ккал в 100г гречки?», «а в шаурме сколько?» — with a «Записать» button.
- **Corrections:** «курица была 250», «не рис а гречка», «забыл добавить соус 20г», or the «Изменить» button.
- **Profile and norm:** sex, age, height, weight, gym sessions, activity, goal → a daily calorie range and macros.
  A custom norm can be set. The day starts at 4 am local time.
- **/today and /week:** what was eaten today, day statuses for the week, the average.
- **Own products:** values from a package («120 ккал Б 20 Ж 5 У 3»), the weight of a piece or a pack.
  One saved product per food.
- **Own dishes:** «💾 Сохранить как блюдо» under an entry, or «запомни блюдо мой коктейль: …». Then the name is enough.
- **Recipes:** a pasted recipe (e.g. from Instagram) is not logged: the bot counts the whole batch, asks how many servings
  it made, saves the dish per serving and offers to log what was eaten.
- **Access:** a new user waits for the admin's approval; message limits per day and per minute.

## Running

```bash
bun install
```

The owner puts the keys into `.env` in the project root (not in git):

```
OPENROUTER_API_KEY=sk-or-...
TELEGRAM_BOT_TOKEN=...
ADMIN_TELEGRAM_ID=...        # if missing, the bot prints it in reply to /start
# optional: KBJU_MODEL, LIMIT_PER_DAY (50), LIMIT_PER_MINUTE (5)
```

```bash
bun run bot      # the bot on this machine (long polling); Ctrl-C stops it. Never run two copies with one token.
bun test         # all tests, free, ~1 s
```

The food database `data/foods.sqlite` is in the repository. To rebuild it: `bun run build:db` (downloads ~210 MB of
source tables once). The bot picks up the new database at its next start.

## Checking the model

```bash
bun run eval                                          # 68 phrases with expected answers, free model, $0
bun run eval --cases buckwheat-plate,recipe-cinnabon  # a subset by id from eval/cases.json
bun run eval:saved                                    # saved products and dishes, with typos
bun run eval:labels                                   # package values in casual text
bun run try "гречка 200г"                             # one phrase end to end; --search "chicken breast raw" = database only
```

A paid model runs only with `--paid`, e.g. `bun run eval --paid --models deepseek/deepseek-v4.1-flash@off`.
The suffix `@off|@low|@medium|@high` turns reasoning off or on; `a+b` means b is the fallback for a.

## How it works

```
text ─▶ parse (model): intent + foods, grams, state, English search words
     ─▶ database search (SQLite FTS5): 6–12 candidates — British first, then French, then American
     ─▶ pick (model): a candidate or a saved product; an estimate per 100 g if nothing fits
     ─▶ code: grams × values per 100 g, pieces and packs, dry → cooked, totals
```

- `src/core/` — recognition and nutrition math; no Bun dependencies, moves to Cloudflare Workers as is.
- `src/bot/` — the Telegram bot: handlers, cards, texts in both languages, storage.
- `src/local/` — running on this machine.
- `scripts/build-food-db.ts` — builds the food database.
- `eval/` — model checks against phrases with expected answers.

## Model

Default: the free `nvidia/nemotron-3.5-super-vl:free@off`. If it does not answer within 10 seconds (90 for long recipes),
returns an error, or the free limit is used up (1,000 requests a day per account), the same request goes to
`deepseek/deepseek-v4.1-flash@off`.

Models on the same phrases (2026-11-06, 63 phrases):

| Model | Fully correct | Kcal in range | $ per 1,000 messages |
|---|---|---|---|
| nemotron-3.5-super-vl:free, reasoning off (default) | 92 % | 95 % | 0 |
| deepseek-v4.1-flash, reasoning off (fallback) | 89 % | 87 % | 0.44 |
| deepseek-v4.1-flash, reasoning on | 98 %* | 100 %* | 1.15 |
| gemini-3.5-flash-lite | 95 %* | 92 %* | 0.14 |
| glm-5.3-flash | 95 %* | 95 %* | 0.49 |
| qwen3.8-flash | 90 %* | 86 %* | 0.91 |
| kimi-k2.6 | 73 %* | 68 %* | 14.26 |

\* on the previous database (before the European tables) and 60 phrases.

## Data

- ANSES-CIQUAL 2020, France — Licence Ouverte / Etalab.
- CoFID 2021, United Kingdom (McCance and Widdowson's) — Open Government Licence v3.0.
- USDA FoodData Central (SR Legacy, Foundation), USA — public domain.

Carbs are stored without fiber everywhere, as on European labels.

## Next

1. Photos: barcode → Open Food Facts, otherwise the model reads the label; up to 10 photos a day.
2. Move to Cloudflare Workers + D1.
3. A Telegram Mini App.
