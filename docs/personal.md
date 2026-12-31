# Личная аналитика (персонаж)

**Существующий модуль слепков статистики привязанного персонажа EXBO + дневной сбор и месячные слепки.**

## Общие сведения

- Привязка персонажа: `POST /api/v1/personal/link`; один персонаж на пользователя (`PersonalProfile`).
- Статистика берётся из профиля EXBO (`stats: [{ id, value }]`).
- Дневной слепок пишется в `personal_daily_snapshots` (уникально `[user_id, day]`, `day` — МСК-дата). Повторный снимок за день перезаписывает запись.
- Существующие `personal_snapshots` и эндпоинты (`/personal/snapshots`, `/personal/summary`) сохранены.
- При смене персонажа или отвязке удаляются `personal_snapshots`, дневные и месячные слепки.

## Кроны

- `personalDailySnapshot` — `50 23 * * *`, `Europe/Moscow`: по одному снимку в день на привязанного пользователя (также обновляется при `link` и `POST /personal/snapshot`).
- `personalMonthlyAggregate` — `0 1 1 * *`, `Europe/Moscow`: агрегирует прошлый МСК-месяц в `personal_monthly_snapshots` (уникально `[user_id, year, month]`), идемпотентно. Дневные слепки старше 13 месяцев прунятся.

## Месячный слепок (`data`)

- `schema_version`, `year`, `month`, `period_start`, `period_end`.
- `character` (`name`, `region`, `uuid`), `profile` (последний `alliance`, `clan`, `lastLogin`).
- `coverage`: `days_with_data`, `days_in_month`, `first_day`, `last_day`, `missing_days`.
- `core` — ключевые статы с `{ start, end, delta, min, max, reset }`:
  `kil`, `dea`, `ast`, `sho-fir`, `sho-hit`, `sho-hea`, `dam-dea-all`, `dam-rec-all`, `max-kil-ser`, `kni-kil`, `mut-kil`, `rad-dea`, `ano-dea`, `pla-tim`, `dis-on-foo`, `que-fin`, `dai-que-fin`, `dun-pas`, `art-col`, `mining-count`, `mon-gai-dro`, `hid-wrk-crft`, `ite-cra`, `completed-ops`, `part-bf`, `br-count`, `pres-plays`, `ach-gai`, `ach-points`.
- `derived`: `kd`, `kda`, `accuracy`, `hs_rate`, `playtime_hours`, `distance_km`, `kills_per_day`, `deaths_per_day`, `active_days`, `avg_playtime_per_active_day`.
- `deltas`: дельты по всем остальным числовым `stat.id`.
- `daily`: дневные дельты ключевых метрик (`kil`, `dea`, `ast`, `sho-fir`, `sho-hit`, `sho-hea`, `pla-tim`, `que-fin`).
- `highlights`: `active_days`, `longest_active_streak`, `best_day`, `best_kills_day`.
- `stages`: личные этапы за месяц (`sessions`, `appearances`, `kills`, `deaths`, `assists`, `kd`) по AI-результатам скриншотов.

### Правила расчёта

- База дельты — последний дневной слепок прошлого месяца; если его нет — первый слепок текущего месяца.
- `delta = end - start`; при `delta < 0` ставится `reset: true`. Дневные дельты для активностей неотрицательны.
- `DATE`-статы (`reg-tim`, `joined-guild`) и нечисловые значения исключаются из дельт.
- Статы `max-*` дополнительно получают `peak` (максимум за месяц).
- `distance_km` считается как `dis-on-foo / 100000`, `playtime_hours` — как `pla-tim / 3600000`.

## API

### `GET /api/v1/personal/monthly?year=`

Требуется `requireAuth`. Возвращает месячные слепки пользователя (по убыванию года/месяца).

### `GET /api/v1/personal/monthly/:year/:month`

Требуется `requireAuth`. Один месячный слепок; `404`, если не найден.

## Использование в рекапе

При генерации годового рекапа месячные слепки за год собираются в секцию `personal` (`totals`, `months`, `best_month`, `coverage`, `character`). В публичной ссылке рекапа секция отдаётся только при `PersonalProfile.is_public = true`.
