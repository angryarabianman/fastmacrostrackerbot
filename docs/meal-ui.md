# Meal UI: architecture and experiment specification

## Scope and activation

`KBJU_MEAL_UI=text` (or an unset flag) forces the text interface. `KBJU_MEAL_UI=widget` makes HTML meal cards available
to every approved user. Each user can choose Plain text or Cards in `/profile` → Meal display. Everyone, including
the admin, starts with text and only an explicit Cards choice enables widgets. The flag controls availability;
it does not select a view or grant access. The normal approval gate still applies. No shared widgets,
public pages, extra hosting, additional model calls or new dependencies are required.

Startup adds nullable `users.meal_ui` (`text` or `widget`) and `users.meal_ui_offer_at` (first invitation attempt).
Migration preserves existing users and meals and can run repeatedly. Disabling the flag retains both fields.

Stop the owner's current polling process before restarting with either setting:

```bash
KBJU_MEAL_UI=widget bun run bot
KBJU_MEAL_UI=text bun run bot
```

An agent must never run either command while the owner's bot is running.

The experiment covers logged meals, meal details opened from the day view, and the meal editor. Library management,
profile/onboarding, day/week summaries, unlogged nutrition questions and recipe setup retain their text interfaces.
Saving a meal as a named dish uses the existing ordinary-message naming flow.

## Responsibilities

| Module | Responsibility |
| --- | --- |
| `src/core/` | Recognition, nutrition calculations, products and recipes. No dependency on either presentation. |
| `meal-editor.ts` | Session lifecycle, validated actions, ordinary-message input, revisions, commits and undo. |
| `meal-editor-state.ts` | Serializable shared session types and callback identifiers. |
| `meal-editor-text.ts` | Text and inline-keyboard rendering. No data writes or access decisions. |
| `meal-presentation.ts` | Small optional presentation contract. An unhandled frame uses the text renderer. |
| `context.ts` | Shared user context; optional external actor/chat supplied before access checks. |
| `meal-widget/api.ts` | Widget query ingress, acknowledgement and the temporary grammY SDK boundary. |
| `meal-widget/index.ts` | Preference enforcement, message binding, Telegram send/edit operations and text fallback. |
| `meal-widget/preferences.ts` | Global availability, per-user choice, profile picker and one-time invitation. |
| `meal-widget/state.ts` | Byte-bounded page data, controls and caption generation. |
| `meal-widget/template.ts` | Immutable HTML/CSS/JavaScript using only Telegram's widget sandbox. |

Both callback buttons and widget requests call the same editor action dispatcher. There is no second implementation
of quantity conversion, macro patches, saved sources, recipe updates or deletion. The existing JSON draft storage
holds optional presentation metadata: the widget's chat/message identifiers, page and retirement marker. Meal rows,
nutrition snapshots and saved-product storage keep their existing formats.

## Preference and invitation flow

The profile button shows the effective view and opens a two-option picker with the current choice marked.
The setting applies to meals opened or edited from then on; it does not replace all historical messages. A query
from an old widget after choosing text opens one text card without executing the old mutation. Widgets have no
display-mode button: switching back belongs only in the profile. Legacy text buttons remain safe to handle but are
removed when their message updates.

A user with no explicit choice and no invitation history gets an optional invitation before their next
successful free-text food result (`log` or `info`). The message explains the visible nutrition, nearby actions,
ordinary chat input, pagination and the route back through `/profile`. It offers Try cards and Keep plain text.
The food result is delivered immediately afterwards without waiting for a button; opting in affects subsequent
cards. No additional recognition runs or duplicate meal writes are made.

Commands, onboarding, weight updates, corrections, invalid food and active editor input do not trigger invitations.
Users who explicitly chose either view are not invited. Admin status changes neither the default view nor the offer.
An SQL conditional update claims
`meal_ui_offer_at` before sending, so concurrent handlers and restarts cannot produce repeated invitations.
A failed send is not retried and must not block the meal result. The bot never broadcasts invitations at startup.
With the global flag off, invitations and widget opt-in are unavailable; users can still choose text in the profile.

## Interaction specification

- Every visible ingredient shows its full name, amount, calories and protein/fat/carbs immediately. Totals always
  describe the consumed meal, including ingredients on other pages. Per-100-g mode changes displayed ingredient
  values, not consumption. A dagger and caption explain entries whose per-100-g values need a unit weight.
- Target six ingredients per page. Long UTF-8 names may reduce page size to fit state limits; do not truncate names
  or silently drop ingredients. Nested recipe ingredients retain their server-side paths.
- Tapping a row reveals its amount and macro actions. Additional actions are behind the local More control.
  Tapping the selected row closes its actions. There is no meal-level More menu in new HTML.
- Meal actions use Telegram's native inline keyboard below the widget: Add product, the per-100-g switch,
  Save as dish and Delete meal. Keep them visible during ingredient selection and input. Undo, Back to the day,
  recipe actions, confirmation and save-for-future controls appear there when applicable. Ingredient editing stays
  inside HTML. Native buttons are outside the widget's 600 px height budget.
- Match the compact six-row prototype: 12/13 px outer spacing, an 8 px inner inset for the selected ingredient,
  and a 5 px gap between filled action buttons. Selection and button backgrounds must remain distinct in both themes.
  Keep the ingredient text aligned when selecting it; do not place text against the rounded highlight's edge.
- Render the meal total and its macros inside the HTML card. Always show today's consumed kcal and exact norm range
  with a thin progress bar, including while ingredient actions or their local More control are open.
  Progress uses the same server-side day total and norm as the text view; historical meals have no today progress.
  The caption contains only input instructions and notices, never a second title, nutrition total or text progress bar.
- No amount steppers or text fields inside the widget. Ordinary chat messages answer the selected input mode.
  Its instructions and macro preview appear in the widget caption. There is no forced reply.
- A normal weight/macro interaction edits the existing widget and caption. A new meal gets a new widget.
  Validation errors and the existing dish-name flow can still send ordinary bot messages.
- Cards belong to individual meal editor sessions, not a single global chat dashboard. Profile and day summaries
  remain separate messages, so opening settings does not replace a meal's contents. Telegram message edits keep the
  original position in chat; a universal widget would move out of view as the user sends more messages.
- Ordinary-message processing renews typing and, after 8 seconds, sends one quiet temporary progress notice.
  It is removed after the result or error, including a notice delivered late. Fast processing, commands and onboarding
  do not add notices. Feedback is best effort, bounded separately from the calculation and independent of the UI mode.
- Macro changes remain drafts until Apply. Re-entering values replaces the preview. Existing revision checks,
  explicit-reply validation, ownership checks and undo apply to both presentations.
- A client without widget support can select Plain text in `/profile` and reopen a meal from `/today`.

## Telegram protocol

Sources: [Widget guide](https://core.telegram.org/bots/widgets),
[sendWidget](https://core.telegram.org/bots/api#sendwidget),
[WidgetQuery](https://core.telegram.org/bots/api#widgetquery),
[answerWidgetQuery](https://core.telegram.org/bots/api#answerwidgetquery),
[editMessageWidgetData](https://core.telegram.org/bots/api#editmessagewidgetdata).

The bot sends independent, non-shared widgets with `allow_queries=true`. No fixed height is requested. The HTML is
immutable after sending, so a new template version affects new messages. Captions are updated separately.

Telegram limits HTML to 32,768 UTF-8 bytes and 4,096 zlib-compressed bytes at level 9. Each of `chat_data` and
`public_data` is limited to 1,024 UTF-8 bytes; query data is limited to 64 bytes. Widget height is at most 600 logical
pixels and internal scrolling is unavailable. Payload limits are checked in the state encoder and automated tests;
layout is also inspected in a local browser. General meal controls do not contribute to the HTML height.

`chat_data` stores the current page, ingredient tuples `[path, name, amount, kcal, protein, fat, carbs]`, consumed totals,
page count, ingredient positions and optional today progress `d: [consumedKcal, normMin, normMax]`.
`public_data` stores the title, selected path, screen and action tuples
`[label, command]`. Despite the field's name, this experiment does not share state between widgets or meals.
Both strings carry revision `r`. The client renders matching revisions and ignores older ones.
Legacy `f`, `g` and `v` controls remain in state for already-sent immutable templates. New HTML ignores them;
native meal controls are sent via `sendWidget.reply_markup` and refreshed with the caption on every render.

Commands use `ux:<session>:<revision>:<action>[:<path>]`. The client sends them synchronously from a real click via
`TelegramWidget.request`. It displays a pending state and request errors. A query is acknowledged promptly;
new state arrives through `editMessageWidgetData` and the Telegram state-change events. The client does not calculate
nutrition or write authoritative state. Local More-menu state does not reach the bot.
Native callbacks carry the same revisioned commands. They pass through the widget adapter before the shared text
callback handler, enforcing identical ownership, exact message binding, preference, retirement and stale-action checks.

Only private-chat data queries are accepted. User access is checked by the shared gate. The widget adapter then checks
the session owner and exact chat/message binding before dispatching an action. A copied command in a different
message cannot edit the session. Forwarded/shared/inline widgets and wallet queries are outside this experiment.

grammY 1.46 does not type these Bot API 10.4 methods and updates. The narrow raw-API casts are confined to `api.ts`;
ingress supplies the actor/chat to the shared context without fabricating callback updates. Polling explicitly
requests `widget_query`, including when the flag is off so already sent widgets remain usable.

## Fallback, rollback and removal

A failed widget send/update or oversized state falls back to the text renderer without re-running recognition or
logging the meal again. A failed update retires that session's widget. An unchanged caption is not a failure.

Disabling the flag affects new cards immediately after restart. A request from an old widget opens its meal in one
text card, without executing the requested mutation. A conditional draft update claims this transition, so concurrent
or repeated legacy requests cannot send more copies. Retired queries are ignored before editor dispatch and cannot
cancel a question in the text card. A failed text send releases the claim for retry.

Retirement removes the old inline keyboard and sends a read-only notice through widget data and caption. New templates
render only that notice. Old immutable templates may still draw controls, but they have no valid commands and the server
ignores the session's retired queries. Subsequent actions on the text card use text editing. No transition adds a meal.

For complete removal:

1. Turn the flag off and verify text flows.
2. Remove `meal-widget/`, its app imports, ingress and presentation construction. Remove the widget-only stats lookup,
   local flag and polling update entry, profile picker/button and invitation calls, localized widget strings and this
   experiment's tests/docs. Leave the additive user columns in place; deleting them is unnecessary for rollback.
3. `showMeal` calls then return false when no presentation is configured, leaving their existing text branches active.
   The optional presentation/session fields and external context fields can be removed later, or retained as the
   shared UI boundary. They do not change stored meal data.
4. Keep the small compatibility handler while old widget actions must still open text cards. Removing it entirely
   means old HTML request buttons stop responding; already-sent `ux:...:text` inline buttons remain safe in the shared editor.

## Validation

Run `bun test` and `bunx tsc --noEmit -p .`. UI changes do not require recognition evals unless prompts or recognition
also change. The tests cover both modes, per-user choices, one-time invitations, additive migration, paging, nested
paths, input/preview/undo, old questions, forged or stale requests, fallback, rollback across restart and
raw/compressed/state byte budgets.

The final check is in the owner's Telegram client after restart: light/dark appearance, six visible nutrition rows,
long ingredient names, More menus, caption input, same-message updates, profile switching and retired-widget behavior. Local browser
inspection and fake API tests cannot confirm Telegram's sandbox rendering or the user's client version.
