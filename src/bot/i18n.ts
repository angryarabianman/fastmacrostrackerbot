import type { DailyActivity, Goal, Sex } from "../core/norms";
import type { Lang } from "./store";

export const langOf = (code?: string): Lang => (code && /^(ru|uk|be|kk)/.test(code) ? "ru" : "en");


const ru = {
  adminNotConfigured: (id: number) =>
    `Админ бота ещё не настроен.\nТвой Telegram ID: <code>${id}</code>\nДобавь <code>ADMIN_TELEGRAM_ID=${id}</code> в .env и перезапусти бота.`,
  pending: "Заявка отправлена. Как только админ её одобрит, я напишу.",
  closed: "Доступ к боту закрыт.",
  adminRequest: (who: string) => `Новая заявка на доступ: ${who}`,
  approve: "Одобрить",
  reject: "Отклонить",
  approvedAdmin: (who: string) => `Одобрено: ${who}`,
  rejectedAdmin: (who: string) => `Отклонено: ${who}`,
  approvedUser: "Доступ открыт! Давай заполним профиль — по нему я посчитаю твою норму калорий.",

  greeting: "👋 <b>Привет! Давай познакомимся</b> — это займёт минуту.\nПо ответам посчитаю твою норму калорий и БЖУ.",
  progress: (n: number, total: number) => `${"●".repeat(n)}${"○".repeat(total - n)}  ${n} из ${total}`,
  askSex: "🙋 Начнём с простого: ты…",
  sex: { male: "Мужчина", female: "Женщина" } satisfies Record<Sex, string>,
  askAge: "🎂 Сколько тебе лет?",
  askHeight: "📏 Какой у тебя рост в сантиметрах?",
  askWeight: "⚖️ Сколько весишь сейчас в кг? Например: <i>80,5</i>",
  askGym: "🏋️ Сколько раз в неделю тренируешься?",
  askActivity: "🚶 А вне зала ты…",
  activity: {
    sedentary: "Сижу за работой",
    moderate: "Много хожу (8–10 тыс. шагов)",
    active: "Работаю на ногах",
  } satisfies Record<DailyActivity, string>,
  askGoal: "🎯 Какая цель?",
  goal: { cut: "Сбросить вес", maintain: "Держать форму", bulk: "Набрать массу" } satisfies Record<Goal, string>,
  askPace: (goal: Goal, lo: string, hi: string) =>
    goal === "cut"
      ? `⏱ Сколько сбрасывать в неделю?\nБезопасно — 0,5–1% веса, для тебя это ${lo}–${hi} кг.\n\nНапиши число: <i>0,5</i>, <i>0,5 кг</i> или <i>500 г</i> — или возьми рекомендацию:`
      : `⏱ Сколько набирать в неделю?\nЧтобы росли мышцы, а не жир — ${lo}–${hi} кг.\n\nНапиши число: <i>0,25</i> или <i>250 г</i> — или возьми рекомендацию:`,
  paceButton: (goal: Goal, kg: string, kcal: string) => `${goal === "cut" ? "−" : "+"}${kg} кг/нед → ${kcal} ккал в день`,
  badPace: (min: string, max: string) => `Нужно число от ${min} до ${max} кг в неделю — например, 0,5 или 500 г.`,
  askTz: "🕐 Последний вопрос: сколько у тебя сейчас времени? Нажми совпадающее или напиши, например <i>22:15</i>.\nТак я узнаю часовой пояс: новый день начинается в 4 утра.",
  badTime: "Не понял время. Напиши как на часах, например 22:15.",
  badNumber: (min: number, max: number) => `Нужно число от ${min} до ${max}.`,
  askNorm: (range: string, bmr: string, tdee: string, first: boolean) =>
    (first ? "🎉 <b>Готово!</b>\n\n" : "") +
    `Рекомендую <b>${range} ккал</b> в день.\n<i>Базовый обмен ${bmr}, расход с активностью ≈ ${tdee} ккал.</i>\n\n` +
    `Подходит? Если у тебя своя норма — напиши её, например <i>2000-2200</i> или <i>2100</i>.`,
  normOk: "Подходит",
  profileTitle: "Профиль",
  fields: {
    sex: "Пол", age: "Возраст", height: "Рост", weight: "Вес", gym: "Тренировки", activity: "Активность",
    goal: "Цель", norm: "Норма", tz: "Часовой пояс", lang: "Язык",
  } as Record<string, string>,
  fieldButtons: {
    sex: "Пол", age: "Возраст", height: "Рост", weight: "Вес", gym: "Тренировки", activity: "Активность",
    goal: "Цель", norm: "Норма", tz: "Пояс", lang: "Язык",
  } as Record<string, string>,
  ageValue: (n: number) => `${n}`,
  heightValue: (n: string) => `${n} см`,
  weightValue: (n: string) => `${n} кг`,
  gymValue: (n: number) => `${n} в неделю`,
  paceValue: (goal: Goal, kg: string) => `${goal === "cut" ? "−" : "+"}${kg} кг в неделю`,
  tzValue: (time: string) => `сейчас у тебя ${time}`,
  langName: { ru: "Русский", en: "English" } as Record<string, string>,
  normOwn: "своя",
  normCalc: "рассчитана по профилю",
  pickField: "Нажми, что изменить:",
  redo: "Заполнить заново",
  back: "← Назад",
  badRange: "Напиши норму так: <i>2000-2200</i> или <i>2100</i> (от 1000 до 6000 ккал).",
  normSummary: (range: string, p: number, f: number, c: number) =>
    `🎯 <b>Твоя норма — ${range} ккал в день</b>\n🥩 Белки ${p} г · 🧈 Жиры ${f} г · 🍞 Углеводы ${c} г\n\nТеперь просто пиши, что съел 👇`,

  help:
    "Напиши, что съел, как тебе удобно. Например:\n" +
    "• <i>200г сырой курицы и 50г сухого орзо</i>\n" +
    "• <i>2 яйца и тост</i>\n" +
    "• <i>гирос в пите</i>\n\n" +
    "Я посчитаю КБЖУ и запишу в сегодняшний день. Под каждой записью есть кнопки «Изменить» и «Удалить».\n\n" +
    "/today — что съедено сегодня; нажми на приём, чтобы изменить или удалить\n" +
    "/week — итоги недели\n" +
    "/profile — изменить профиль и норму\n" +
    "/products — сохранённые продукты и блюда\n\n" +
    "Другая марка или свой вес штуки: под записью нажми «Изменить» → «🏷 КБЖУ» или сразу напиши КБЖУ рядом: " +
    "<i>творожный сыр 120г, 116 ккал Б 6 Ж 7 У 5 на 100г</i>\n" +
    "Своё блюдо: под записью из нескольких продуктов нажми «💾 Сохранить как блюдо» или напиши " +
    "<i>запомни блюдо мой коктейль: 30г протеина, 300мл молока, банан</i>",
  needProfile: "Сначала заполни профиль: /profile",
  other: "Я понимаю только еду. Напиши, например: <i>200г творога</i>. Подробнее — /help",
  limitDay: (n: number) => `На сегодня лимит в ${n} сообщений исчерпан. Он сбросится в 4 утра.`,
  limitMinute: "Слишком часто — подожди минуту.",
  failed: "Не получилось разобрать, попробуй ещё раз или переформулируй.",

  meal: { breakfast: "Завтрак", lunch: "Обед", dinner: "Ужин", late: "Поздний перекус" } as Record<string, string>,
  logged: (meal: string) => `${meal} записан`,
  info: "Справка · не записано",
  edited: (meal: string) => `${meal} исправлен`,
  deleted: "Удалено",
  alreadyDeleted: "Эта запись уже удалена",
  toDay: "← К дню",
  total: "Итого",
  btnEdit: "Изменить",
  btnDelete: "Удалить",
  btnLog: "Записать",
  editHint: "Напиши, что поправить: <i>курица 250г</i>, <i>убери огурец</i>, <i>добавь соус 20г</i>, <i>не рис, а гречка</i>.",
  nothingToEdit: "Пока нечего исправлять — сначала запиши еду.",
  editMissed: (what: string) => `Не нашёл в записи: ${what}. Попробуй назвать продукт так же, как в карточке.`,
  estimateNote: "≈ — значения примерные.",
  units: { piece: "шт", pack: "уп.", scoop: "скуп", slice: "ломт.", serving: "порц." } as Record<string, string>,
  btnByDb: "Считать по общей базе",
  btnByMine: "Считать по моим данным",
  btnChangeSource: "Сменить источник",
  savedMark: "по сохранённым данным",
  btnSaveDish: "💾 Сохранить как блюдо",
  fixByText: "✏️ Изменить вес или продукты",
  btnItemValues: (label: string) => `🏷 КБЖУ · ${label}`,
  valuesSeparately:
    "Здесь меняются только вес и продукты: <i>курица 250г</i>, <i>убери огурец</i>, <i>добавь соус 20г</i>.\n" +
    "КБЖУ продукта меняется отдельно — нажми на него:",
  valuesAfterEdit: "КБЖУ продукта меняется отдельно — нажми на него:",
  pickItem: "Выбери продукт",
  askProductInfo: (label: string) =>
    `<b>${label}</b> — напиши значения с упаковки или вес штуки, как удобно:\n` +
    "• <i>в 100 г: 120 ккал Б 20 Ж 5 У 3</i>\n• <i>1 шт = 60 г</i>\n• <i>пачка 180 г</i>",
  noProductInfo: "Не нашёл ни КБЖУ, ни веса. Напиши, например: <i>в 100 г: 120 ккал Б 20 Ж 5 У 3</i> или <i>1 шт = 60 г</i>.",
  saveQuestion: (name: string) => `Сохранить это для «${name}» на будущее?`,
  btnRemember: "✅ Да, всегда считать так",
  btnOnlyNow: "Нет, только в этой записи",
  remembered: (name: string, details: string) => `💾 Сохранил «${name}»: ${details}.\nТеперь буду считать так.`,
  updatedProduct: (name: string, details: string) => `💾 Обновил «${name}»: ${details}.`,
  replacedProduct: (old: string, name: string, details: string) => `💾 Заменил «${old}» на «${name}»: ${details}.\nТеперь буду считать так.`,
  per100Details: (kcal: string, p: string, f: string, c: string) => `${kcal} ккал · Б ${p} · Ж ${f} · У ${c} на 100 г`,
  perUnitDetails: (unit: string) => `значения на 1 ${unit}`,
  unitDetails: (unit: string, grams: string) => `1 ${unit} = ${grams} г`,
  approxDetails: "часть значений — примерно, по похожему продукту",
  mismatch: "⚠️ Цифры не сходятся между собой — проверь, нет ли опечатки.",
  askDishName: "Как назвать блюдо? Например: <i>мой коктейль</i>",
  dishSaved: (name: string, grams: string, kcal: string, macros: string) =>
    `💾 Сохранил блюдо «${name}»: порция ${grams} г · ${kcal} ккал · ${macros}.\nНапиши «${name}» — запишу целиком.`,
  dishSavedPortions: (name: string, n: number, grams: string, kcal: string, macros: string) =>
    `💾 Сохранил блюдо «${name}»: ${n} порц. по ${grams} г.\nОдна порция — <b>${kcal} ккал</b> · ${macros}.\n` +
    `Потом пиши, например, <i>${name}, 2 шт</i> — запишу.`,
  minor: "Мелочи",
  recipeTitle: (name: string) => `Рецепт: ${name}`,
  recipeNoName: "Рецепт",
  recipeWhole: "На весь рецепт",
  recipeComposition: (n: number) => `Состав (${n}):`,
  askServings: "<b>Сколько порций или штук получилось?</b>\nНажми или напиши число.",
  servingsFromRecipe: (n: number) => `✅ ${n}, как в рецепте`,
  askLogNow: "<b>Записать сейчас?</b> Сколько порций съел:",
  btnLogAll: (n: number) => `Все ${n}`,
  btnDontLog: "Не записывать",
  ofRecipe: (n: number) => `рецепт на ${n}`,
  productsTitle: "💾 <b>Сохранённые продукты и блюда</b>",
  productsEmpty:
    "💾 Пока ничего не сохранено.\n\n" +
    "<b>Продукт</b> (другая марка, свой вес штуки): под записью нажми «Изменить», выбери продукт и напиши значения с упаковки. " +
    "Или напиши: <i>запомни: творог 5% — 120 ккал Б 18 Ж 5 У 3, пачка 180 г</i>\n\n" +
    "<b>Блюдо</b>: под записью из нескольких продуктов нажми «💾 Сохранить как блюдо». " +
    "Или напиши: <i>запомни блюдо мой коктейль: 30г протеина, 300мл молока, банан</i>",
  productsHint: "Нажми, чтобы удалить:",
  dishMark: "блюдо",
  deletedProduct: (name: string) => `Удалил «${name}»`,
  draftGone: "Эта справка уже записана или устарела.",
  weightSaved: (kg: string, range: string) => `Вес ${kg} кг записан. Норма: ${range} ккал в день.`,

  kcal: "ккал",
  g: "г",
  today: "Сегодня",
  of: "из",
  left: (n: string) => `осталось ${n}`,
  over: (n: string) => `перебор ${n}`,
  inRange: "в норме",
  toMin: (n: string) => `до нормы ещё ${n}`,
  macros: (p: string, f: string, c: string) => `Б ${p} · Ж ${f} · У ${c}`,
  noMeals: "Пока ничего не записано.",
  macroShort: ["Б", "Ж", "У"] as [string, string, string],
  kcalShort: "Ккал",
  mealsTitle: "Приёмы пищи",
  macroNames: ["Белки", "Жиры", "Углеводы"] as [string, string, string],
  todayMark: "сегодня",
  noEntries: "нет записей",
  ahead: "впереди",
  normTitle: "Норма",
  weekTitle: "Неделя",
  normLine: (range: string, p: number, f: number, c: number) => `Норма: ${range} ккал · Б ${p} · Ж ${f} · У ${c}`,
  weekAverage: (avg: string, good: number, logged: number) => `В среднем ${avg} ккал в день · в норме ${good} из ${logged} дн.`,
  legend: "🔵 сильно меньше нормы · 🟡 чуть больше · 🔴 сильно больше",
  // the /week picture and its caption
  week: {
    span: (from: string, to: string) => `${from}–${to}`,
    over: (kcal: string) => `+${kcal} ккал сверх нормы`,
    under: (kcal: string) => `−${kcal} ккал ниже нормы`,
    even: "Все дни в норме",
    empty: "На этой неделе пока нет записей",
    average: (days: number, kcal: string) =>
      `В среднем за ${days} ${days % 10 === 1 && days % 100 !== 11 ? "день" : days % 10 >= 2 && days % 10 <= 4 && (days % 100 < 12 || days % 100 > 14) ? "дня" : "дней"}: ${kcal} ккал`,
    dark: "🌙 Тёмная тема",
    light: "☀️ Светлая тема",
  },

  // the admin's hidden /stats; nobody else sees these
  stats: {
    title: (days: number) => `📊 <b>За ${days} дней</b>`,
    messages: (n: number) => `${n} сообщ.`,
    actions: "Кнопки и команды",
    unused: "Не пользовался",
    problems: (n: number) => `⚠️ <b>Проблемы</b> (${n})`,
    before: "до этого",
    none: "Пока ничего не записано.",
    names: {
      log: "записал еду", info: "справка", edit_last: "правка", weight: "вес", save_product: "запомнил продукт",
      save_recipe: "запомнил блюдо", recipe: "рецепт", other: "не по теме",
      "pending:product_info": "ответ на 🏷", "pending:recipe_name": "название блюда", "pending:recipe_servings": "порции рецепта",
      "meal:edit": "Изменить", "meal:del": "Удалить", "meal:back": "← Назад", "meal:fix": "Изменить вес или продукты",
      mi: "🏷 КБЖУ", dv: "приём из /today", "dv:d": "Удалить из /today", "dv:e": "Изменить из /today", "dv:day": "← К дню",
      "pd:save": "сохранить на будущее", "pd:skip": "только в этой записи", rc: "сохранить как блюдо", alt: "сменить источник",
      "alt:s": "сменить источник", "draft:log": "записать справку", "pr:del": "удалить продукт",
      pf: "профиль", rs: "выбрал порции рецепта", rl: "записал из рецепта",
      not_understood: "не понял", edit_missed: "не нашёл, что править", nothing_to_edit: "нечего править",
      values_hint: "КБЖУ в правке → 🏷", label_unread: "не разобрал КБЖУ", failed: "сбой распознавания", error: "ошибка бота", week_picture: "не нарисовалась /week",
      limit: "упёрся в лимит",
      "wk:theme:dark": "тёмная тема /week", "wk:theme:light": "светлая тема /week",
    } as Record<string, string>,
  },
  commands: { today: "Сегодня", week: "Неделя", profile: "Профиль и норма", products: "Сохранённые продукты и блюда", help: "Как пользоваться" },
};

type Dict = typeof ru;

const en: Dict = {
  adminNotConfigured: (id) =>
    `The bot admin is not configured yet.\nYour Telegram ID: <code>${id}</code>\nAdd <code>ADMIN_TELEGRAM_ID=${id}</code> to .env and restart the bot.`,
  pending: "Request sent. I'll message you once the admin approves it.",
  closed: "Access to this bot is closed.",
  adminRequest: (who) => `New access request: ${who}`,
  approve: "Approve",
  reject: "Reject",
  approvedAdmin: (who) => `Approved: ${who}`,
  rejectedAdmin: (who) => `Rejected: ${who}`,
  approvedUser: "You're in! Let's fill in your profile so I can work out your calorie target.",

  greeting: "👋 <b>Hi! Let's get to know each other</b> — it takes a minute.\nFrom your answers I'll work out your calorie and macro targets.",
  progress: (n, total) => `${"●".repeat(n)}${"○".repeat(total - n)}  ${n} of ${total}`,
  askSex: "🙋 Let's start simple: you are…",
  sex: { male: "Man", female: "Woman" },
  askAge: "🎂 How old are you?",
  askHeight: "📏 How tall are you, in cm?",
  askWeight: "⚖️ How much do you weigh now, in kg? For example: <i>80.5</i>",
  askGym: "🏋️ How many workouts a week?",
  askActivity: "🚶 Outside the gym, you…",
  activity: { sedentary: "Sit at work", moderate: "Walk a lot (8–10k steps)", active: "Work on my feet" },
  askGoal: "🎯 What's your goal?",
  goal: { cut: "Lose weight", maintain: "Stay in shape", bulk: "Gain muscle" },
  askPace: (goal, lo, hi) =>
    goal === "cut"
      ? `⏱ How much to lose per week?\nSafe is 0.5–1% of body weight — ${lo}–${hi} kg for you.\n\nType a number: <i>0.5</i>, <i>0.5 kg</i> or <i>500 g</i> — or take the recommendation:`
      : `⏱ How much to gain per week?\nFor muscle rather than fat: ${lo}–${hi} kg.\n\nType a number: <i>0.25</i> or <i>250 g</i> — or take the recommendation:`,
  paceButton: (goal, kg, kcal) => `${goal === "cut" ? "−" : "+"}${kg} kg/week → ${kcal} kcal a day`,
  badPace: (min, max) => `I need a number from ${min} to ${max} kg per week — e.g. 0.5 or 500 g.`,
  askTz: "🕐 Last one: what time is it for you now? Tap the matching one or type it, e.g. <i>22:15</i>.\nThat tells me your time zone: a new day starts at 4 am.",
  badTime: "Couldn’t read the time. Type it as on your clock, e.g. 22:15.",
  badNumber: (min, max) => `I need a number from ${min} to ${max}.`,
  askNorm: (range, bmr, tdee, first) =>
    (first ? "🎉 <b>Done!</b>\n\n" : "") +
    `I suggest <b>${range} kcal</b> a day.\n<i>BMR ${bmr}, with activity ≈ ${tdee} kcal.</i>\n\n` +
    `Does that work? If you have your own target, type it, e.g. <i>2000-2200</i> or <i>2100</i>.`,
  normOk: "Sounds good",
  profileTitle: "Profile",
  fields: {
    sex: "Sex", age: "Age", height: "Height", weight: "Weight", gym: "Workouts", activity: "Activity",
    goal: "Goal", norm: "Target", tz: "Time zone", lang: "Language",
  },
  fieldButtons: {
    sex: "Sex", age: "Age", height: "Height", weight: "Weight", gym: "Workouts", activity: "Activity",
    goal: "Goal", norm: "Target", tz: "Time zone", lang: "Language",
  },
  ageValue: (n) => `${n}`,
  heightValue: (n) => `${n} cm`,
  weightValue: (n) => `${n} kg`,
  gymValue: (n) => `${n} a week`,
  paceValue: (goal, kg) => `${goal === "cut" ? "−" : "+"}${kg} kg a week`,
  tzValue: (time) => `it's ${time} for you now`,
  langName: { ru: "Русский", en: "English" },
  normOwn: "your own",
  normCalc: "calculated from your profile",
  pickField: "Tap what to change:",
  redo: "Start over",
  back: "← Back",
  badRange: "Type the target like <i>2000-2200</i> or <i>2100</i> (1000 to 6000 kcal).",
  normSummary: (range, p, f, c) =>
    `🎯 <b>Your target — ${range} kcal a day</b>\n🥩 Protein ${p} g · 🧈 Fat ${f} g · 🍞 Carbs ${c} g\n\nNow just tell me what you eat 👇`,

  help:
    "Tell me what you ate, any way you like. For example:\n" +
    "• <i>200g raw chicken and 50g dry orzo</i>\n" +
    "• <i>2 eggs and a toast</i>\n" +
    "• <i>gyros pita</i>\n\n" +
    "I'll count the calories and macros and add them to today. Every entry has Edit and Delete buttons.\n\n" +
    "/today — what you've eaten today; tap a meal to edit or delete it\n" +
    "/week — your week so far\n" +
    "/profile — change your profile and target\n" +
    "/products — saved products and dishes\n\n" +
    "Another brand or your own piece weight: tap Edit → «🏷 Macros» under an entry, or type the values right away: " +
    "<i>cream cheese 120g, 116 kcal P 6 F 7 C 5 per 100g</i>\n" +
    "Your own dish: under an entry of several products tap “💾 Save as a dish”, or write " +
    "<i>remember dish my shake: 30g protein, 300ml milk, banana</i>",
  needProfile: "Fill in your profile first: /profile",
  other: "I only understand food. Try <i>200g cottage cheese</i>. More: /help",
  limitDay: (n) => `You've used today's ${n} messages. The limit resets at 4 am.`,
  limitMinute: "Too fast — wait a minute.",
  failed: "Couldn't read that, try again or rephrase.",

  meal: { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", late: "Late snack" },
  logged: (meal) => `${meal} logged`,
  info: "Just checking · not logged",
  edited: (meal) => `${meal} updated`,
  deleted: "Deleted",
  alreadyDeleted: "This entry is already deleted",
  toDay: "← Back to the day",
  total: "Total",
  btnEdit: "Edit",
  btnDelete: "Delete",
  btnLog: "Log it",
  editHint: "Tell me what to fix: <i>chicken 250g</i>, <i>remove the cucumber</i>, <i>add sauce 20g</i>, <i>not rice but buckwheat</i>.",
  nothingToEdit: "Nothing to fix yet — log some food first.",
  editMissed: (what) => `Couldn't find in the entry: ${what}. Try naming it as on the card.`,
  estimateNote: "≈ — approximate values.",
  units: { piece: "pc", pack: "pack", scoop: "scoop", slice: "slice", serving: "serving" },
  btnByDb: "Count by the database",
  btnByMine: "Count by my data",
  btnChangeSource: "Change the source",
  savedMark: "by your saved data",
  btnSaveDish: "💾 Save as a dish",
  fixByText: "✏️ Change weights or foods",
  btnItemValues: (label) => `🏷 Macros · ${label}`,
  valuesSeparately:
    "This changes only weights and foods: <i>chicken 250g</i>, <i>remove the cucumber</i>, <i>add sauce 20g</i>.\n" +
    "A food's own macros are changed separately — tap it:",
  valuesAfterEdit: "A food's own macros are changed separately — tap it:",
  pickItem: "Pick a product",
  askProductInfo: (label) =>
    `<b>${label}</b> — type the values from the package or the weight of one piece, any way you like:\n` +
    "• <i>per 100 g: 120 kcal P 20 F 5 C 3</i>\n• <i>1 pc = 60 g</i>\n• <i>pack 180 g</i>",
  noProductInfo: "I found neither values nor a weight. Try <i>per 100 g: 120 kcal P 20 F 5 C 3</i> or <i>1 pc = 60 g</i>.",
  saveQuestion: (name) => `Save this for “${name}” for the future?`,
  btnRemember: "✅ Yes, always count it this way",
  btnOnlyNow: "No, only this entry",
  remembered: (name, details) => `💾 Saved “${name}”: ${details}.\nI'll count it like this from now on.`,
  updatedProduct: (name, details) => `💾 Updated “${name}”: ${details}.`,
  replacedProduct: (old, name, details) => `💾 Replaced “${old}” with “${name}”: ${details}.\nI'll count it like this from now on.`,
  per100Details: (kcal, p, f, c) => `${kcal} kcal · P ${p} · F ${f} · C ${c} per 100 g`,
  perUnitDetails: (unit) => `values per 1 ${unit}`,
  unitDetails: (unit, grams) => `1 ${unit} = ${grams} g`,
  approxDetails: "some values are approximate, from a similar food",
  mismatch: "⚠️ The numbers don't add up — check for a typo.",
  askDishName: "What do we call the dish? For example: <i>my shake</i>",
  dishSaved: (name, grams, kcal, macros) =>
    `💾 Saved the dish “${name}”: a serving is ${grams} g · ${kcal} kcal · ${macros}.\nType “${name}” and I'll log the whole thing.`,
  dishSavedPortions: (name, n, grams, kcal, macros) =>
    `💾 Saved the dish “${name}”: ${n} servings of ${grams} g.\nOne serving is <b>${kcal} kcal</b> · ${macros}.\n` +
    `Later just write, e.g., <i>${name}, 2 pcs</i> and I'll log it.`,
  minor: "Small stuff",
  recipeTitle: (name) => `Recipe: ${name}`,
  recipeNoName: "Recipe",
  recipeWhole: "Whole recipe",
  recipeComposition: (n) => `Ingredients (${n}):`,
  askServings: "<b>How many servings or pieces did it make?</b>\nTap or type a number.",
  servingsFromRecipe: (n) => `✅ ${n}, as in the recipe`,
  askLogNow: "<b>Log some now?</b> How many servings did you eat:",
  btnLogAll: (n) => `All ${n}`,
  btnDontLog: "Don't log",
  ofRecipe: (n) => `recipe makes ${n}`,
  productsTitle: "💾 <b>Saved products and dishes</b>",
  productsEmpty:
    "💾 Nothing saved yet.\n\n" +
    "<b>A product</b> (another brand, your piece weight): tap Edit under an entry, pick the product and type the package values. " +
    "Or write: <i>remember: cottage cheese 5% — 120 kcal P 18 F 5 C 3, pack 180 g</i>\n\n" +
    "<b>A dish</b>: under an entry of several products tap “💾 Save as a dish”. " +
    "Or write: <i>remember dish my shake: 30g protein, 300ml milk, banana</i>",
  productsHint: "Tap to delete:",
  dishMark: "dish",
  deletedProduct: (name) => `Deleted “${name}”`,
  draftGone: "This one is already logged or expired.",
  weightSaved: (kg, range) => `Weight ${kg} kg saved. Target: ${range} kcal a day.`,

  kcal: "kcal",
  g: "g",
  today: "Today",
  of: "of",
  left: (n) => `${n} left`,
  over: (n) => `${n} over`,
  inRange: "on target",
  toMin: (n) => `${n} to go`,
  macros: (p, f, c) => `P ${p} · F ${f} · C ${c}`,
  noMeals: "Nothing logged yet.",
  macroShort: ["P", "F", "C"],
  kcalShort: "Kcal",
  mealsTitle: "Meals",
  macroNames: ["Protein", "Fat", "Carbs"],
  todayMark: "today",
  noEntries: "nothing logged",
  ahead: "ahead",
  normTitle: "Target",
  weekTitle: "Week",
  normLine: (range, p, f, c) => `Target: ${range} kcal · P ${p} · F ${f} · C ${c}`,
  weekAverage: (avg, good, logged) => `Average ${avg} kcal a day · ${good} of ${logged} days on target`,
  legend: "🔵 well under · 🟡 a bit over · 🔴 well over",
  week: {
    span: (from, to) => `${from}–${to}`,
    over: (kcal) => `+${kcal} kcal over target`,
    under: (kcal) => `−${kcal} kcal under target`,
    even: "Every day on target",
    empty: "Nothing logged this week yet",
    average: (days, kcal) => `Average over ${days} ${days === 1 ? "day" : "days"}: ${kcal} kcal`,
    dark: "🌙 Dark theme",
    light: "☀️ Light theme",
  },

  stats: {
    title: (days) => `📊 <b>Last ${days} days</b>`,
    messages: (n) => `${n} msgs`,
    actions: "Buttons and commands",
    unused: "Never used",
    problems: (n) => `⚠️ <b>Problems</b> (${n})`,
    before: "before",
    none: "Nothing recorded yet.",
    names: {
      log: "logged food", info: "lookup", edit_last: "edit", weight: "weight", save_product: "saved a product",
      save_recipe: "saved a dish", recipe: "recipe", other: "off topic",
      "pending:product_info": "answer to 🏷", "pending:recipe_name": "dish name", "pending:recipe_servings": "recipe servings",
      "meal:edit": "Edit", "meal:del": "Delete", "meal:back": "← Back", "meal:fix": "Change weights or foods",
      mi: "🏷 Macros", dv: "meal from /today", "dv:d": "Delete from /today", "dv:e": "Edit from /today", "dv:day": "← Back to the day",
      "pd:save": "save for the future", "pd:skip": "only this entry", rc: "save as a dish", alt: "change source",
      "alt:s": "change source", "draft:log": "log a lookup", "pr:del": "delete a product",
      pf: "profile", rs: "picked recipe servings", rl: "logged from a recipe",
      not_understood: "not understood", edit_missed: "edit target not found", nothing_to_edit: "nothing to edit",
      values_hint: "macros in an edit → 🏷", label_unread: "macros not read", failed: "recognition failed", error: "bot error", week_picture: "/week picture failed",
      limit: "hit a limit",
      "wk:theme:dark": "dark theme /week", "wk:theme:light": "light theme /week",
    },
  },
  commands: { today: "Today", week: "Week", profile: "Profile and target", products: "Saved products and dishes", help: "How to use" },
};

export const texts = (lang: Lang): Dict => (lang === "ru" ? ru : en);
