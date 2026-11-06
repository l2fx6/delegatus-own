# Форк Delegatus: правила, щоб upstream лишався зливним

Цей каталог описує, як форк живе поруч з upstream. Аудит UX і робочі потоки W0–W6 — у `ux-audit.md`.

## Де що лежить

- Код форку живе в `src/fork/`. Клавіші — `src/fork/keys/`, локальні налаштування — `src/fork/prefs/`, палітра команд і «перейти до» — `src/fork/palette/` (нечіткий фільтр, перелік пунктів, діалог налаштувань, дії дошки; без нового серверного API).
- Рядки форку живуть у `src/lib/i18n/fork.en.ts` і `src/lib/i18n/fork.uk.ts`. Кожен ключ починається з `fork.`, upstream-ключі ніколи не перевизначаються. Це перевіряє `src/lib/i18n/fork.test.ts`.
- В upstream-файлах лишаються тільки точки монтування: імпорт і один рядок виклику. Наявні upstream-обробники клавіш не переписуються і не переносяться; виняток — виправлення в самому обробнику, названі в `ux-audit.md`.
- Нова клавіша форку — це запис у `FORK_KEYS` (`src/fork/keys/registry.ts`) з ідентифікатором, клавішами, областю, підписом і умовою. Оверлей `?` показує реєстр форку і список upstream-клавіш.
- Налаштування, що належать пристрою (наприклад, «Enter — новий рядок»), зберігаються в `localStorage` за зразком `src/lib/audio/prefs.ts`, без сервера.

## Точки монтування в upstream-файлах

- `src/lib/i18n/core.ts` — словники форку.
- `src/components/Viewer.tsx` — спільний guard і `isKey` для N, F, B, `/`; гілка N бере порядок обходу з `src/fork/keys/waiting.ts` і закриває плаваючу панель (виправлення в обробнику, назване в аудиті, F9); `ForkKeysHost`; `CommandPalette` (один рядок після `ForkKeysHost`, не монтується на телефоні).
- `src/components/kanban/KanbanBoard.tsx` — спільний guard і `isKey` для клавіш дошки й картки; виклик `useForkBoardActions`, яким дошка віддає палітрі «нова задача», «новий агент» і перемикач місця.
- `src/components/search/GlobalSearch.tsx` — початковий запит із палітри (`takeSearchSeed`) для режиму «шукати в повідомленнях…».
- `src/components/conversation/OwnMessageSteps.tsx` — ⌥↑/⌥↓ у заповненому полі лишаються macOS.
- `src/components/ComposerBar.tsx` — налаштування Enter, підказка надсилання.
- `src/components/headerMenu/HeaderMenu.tsx` — рядок налаштування й рядок «Клавіші» в меню ⋯.
- `src/components/decisions/DecisionCard.tsx`, `src/components/prototypeReview/PrototypeReview.tsx` — підказка ⌘↩ на кнопці.

## Злиття upstream

```
git fetch upstream
git switch -c merge/upstream-<YYYY-MM-DD> origin/main
git merge upstream/main
```

Далі розв'язати конфлікти (їх очікуємо саме в точках монтування вище), прогнати перевірки й відкрити PR у форк. Remote `upstream` має вимкнений push.

## Dependabot

У форку вимкнено: `.github/dependabot.yml` видалено. Workflow `dependabot-lockfile.yml` лишається; без PR від Dependabot він просто не запускається.
