# KBJU bot (fastmacrostrackerbot)

A Telegram bot that counts calories, protein, fat and carbs (КБЖУ) from plain text:
«200г сырой курицы + орзо 50г в сыром виде», «тарелка гречки», «мой коктейль». For the owner and friends across Europe.

The model only parses the text and picks a food from the database matches — code computes every number.

Project rules, architecture and how to make changes: [AGENTS.md](AGENTS.md).
The optional meal-card UI boundary and Telegram widget protocol: [docs/meal-ui.md](docs/meal-ui.md).

## Features

- **Logging food in free text**, Russian or English, typos included. A card with macros per food and the day's total.
  Every ingredient is visible in its original order, including low-calorie foods. A «КБЖУ на 100 г» / «КБЖУ на порцию» switch changes
  all ingredient values without changing the consumed total.
- **Questions without logging:** «сколько ккал в 100г гречки?», «а в шаурме сколько?» — with a «Записать» button.
- **Corrections:** «курица была 250», «не рис а гречка», «забыл добавить соус 20г», or the «Изменить» button.
  The button opens ingredients with «КБЖУ» on the left and «Количество» on the right, plus «Удалить» and «Добавить продукт».
  Amounts accept grams or a count; unit weights are edited separately. Macros have an explicit per-100-g or per-unit basis,
  accept one to four numbers in calorie/protein/fat/carb order («90 20» changes calories and protein),
  a minus sign for skipped fields («90 - 1 0»), and show a preview before «Применить». Named values are also accepted.
  Omitted fields stay unchanged. Both flows run without a model. Input uses ordinary messages without ForceReply;
  the macro preview keeps input open until Apply or Cancel, and new values replace the unsaved preview.
  «Ввести заново» opens a fresh input; «- - - -» keeps all original values without saving changes.
  Errors describe the invalid field or input mode. Optional replies to a question or its error are accepted;
  explicit replies to closed questions and stale buttons cannot edit another item.
  Editing has no time limit. Old buttons refresh the current composition rather than replaying an outdated action.
  Changes and deletions can be undone.
  Quantity questions show the product, its current amount and input examples, without nutrition blocks.
  Product menus show nutrition once; meal cards keep the switch between per-100-g and consumed amounts.
- **Profile and norm:** sex, age, height, weight, gym sessions, activity, goal → a daily calorie range and macros.
  A custom norm can be set. The day starts at 4 am local time.
- **/today and /week:** what was eaten today, day statuses for the week, the average.
- **Own products:** values from a package («120 ккал Б 20 Ж 5 У 3»), the weight of a piece or a pack.
  One saved product per food.
- **Own dishes:** «💾 Сохранить как блюдо» under an entry, or «запомни блюдо мой коктейль: …». Then the name is enough.
  `/products` opens saved products and dish cards. A dish shows its ingredients and lets you choose servings and log them.
  Library edits affect future servings; logged meals keep their ingredient snapshots. Updating a saved dish from a meal
  requires the separate «Обновить сохранённое блюдо» action.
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
# optional: KBJU_MEAL_UI=text (default) or widget (enable user-selectable cards)
```

```bash
bun run bot      # the bot on this machine (long polling); Ctrl-C stops it. Never run two copies with one token.
bun test         # all tests, free, ~1 s
```

### Optional widget cards

After stopping the running bot, the owner can try `KBJU_MEAL_UI=widget bun run bot`.
With the flag enabled, every approved user can choose Plain text or Cards in `/profile` → Meal display.
The choice is saved per user. Everyone, including the admin, keeps plain text until explicitly choosing Cards.
The flag only makes that choice available. Use `KBJU_MEAL_UI=text bun run bot` to force text without erasing preferences.
Startup adds two nullable user columns for the choice and invitation history; existing meals are unchanged.

Before the next successful food calculation result (`log` or `info`), a user with no explicit display choice receives one optional
invitation explaining cards, ordinary-message input and how to switch back in `/profile`. The calculation continues
without waiting for a choice. Commands, weight updates, editing and onboarding do not trigger it. An atomic claim
prevents repeat invitations, including after restart or a failed delivery. No startup broadcast is sent.
The admin receives the same one-time invitation and uses the same opt-in rules as everyone else.

Widget cards show every displayed ingredient's amount, calories and protein/fat/carbs before any tap.
They target six ingredients per page; unusually long names can require smaller pages to fit Telegram's state limit.
Tap a product for its actions. Amounts and macros are entered in the normal chat, with instructions in the card's
caption; the same widget is updated after input. Calculations, macro previews, ownership checks and undo use
the existing editor. Saved-product management, onboarding, recipe setup and day/week summaries keep their text UI.
Meal actions are native Telegram buttons below the card. They remain visible when a product is selected;
the total, macros and daily progress stay inside the HTML. Only ingredient editing uses controls inside the widget.

Display mode is changed only in `/profile` → Meal display; widgets have no text-mode switch.
For a client without widget support, select Plain text in the profile and reopen the meal from `/today`.
If a widget API operation
fails or its data exceeds Telegram's limits, the editor uses a text card. After disabling the flag, old widget actions
open one text card instead of executing the requested edit. Subsequent clicks on that retired widget are ignored,
including after restart. Legacy text buttons follow the same one-time transition and are removed when the widget updates.
Already sent HTML cannot be replaced; future layout changes
apply to new widget messages. See the [UI specification](docs/meal-ui.md) for the protocol and removal steps.

The automated tests use a fake Telegram API. The actual Telegram client's layout and gestures must be checked by
the owner after restarting; the agent never starts another polling instance.

Telegram requests have a 15-second deadline; polling holds for up to 10 seconds before reconnecting.
While processing ordinary messages for an onboarded user, the bot renews the typing indicator and shows one quiet
progress notice after 8 seconds. It removes the notice after the result or error. Fast replies, profile/today commands
and onboarding do not add progress messages. Feedback requests have a separate 2-second deadline and cannot block
the calculation; late progress messages are cleaned up as well. This changes feedback, not model latency or update ordering.
Button acknowledgements have a separate 2-second deadline. An expired or failed acknowledgement does not cancel
the action, which still checks entry ownership and revision. Slow handlers (3 seconds or more) are recorded in
the admin's problem history with total duration and time spent on each Telegram API method, without request payloads.
Polling network failures are logged separately in the terminal.
Unexpected editor failures are recorded in the same admin history with the operation, error type and problem input;
ordinary input validation and stale-edit conflicts are not technical failures. Raw provider errors are not exposed.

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
