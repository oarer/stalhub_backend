# Рекап года

**Персональная годовая карточка активности пользователя на StalHub (с 2027 года).**

## Общие сведения

- Год считается по календарю МСК: `[01.01 YYYY 00:00 МСК, 01.01 YYYY+1 00:00 МСК)`.
- Поддерживаются годы начиная с **2027** (`RECAP_MIN_YEAR`).
- Данные замораживаются в `user_recaps.data` при генерации; последующие удаления контента карточку не меняют.
- Карточка года становится доступна только после подтверждения администрацией (статус `PUBLISHED`).
- Генерируется для всех пользователей, зарегистрированных до конца периода; неактивные получают нулевые счётчики.
- Просмотры контента не являются историчными: для «топов» используются текущие счётчики на момент генерации.

### Что входит в карточку

- `account`: дата регистрации, дни на сайте, признак регистрации в этом году.
- `content`:
  - `builds.created` — количество опубликованных сборок, созданных за год (`Build.created_at`);
  - `posts`, `articles` (только `APPROVED`), `arts`, `tier_lists` (`USER`, публичные, не удалённые): количество созданного и топ-объект по счётчикам (звёзды → комментарии → просмотры; где счётчик недоступен — 0). NSFW-арты не попадают в топ.
- `interactions`:
  - комментарии написанные и полученные (всего и по типам целей/контента);
  - звёзды поставленные и полученные (всего и по `target_type`);
  - голоса в StalZone Awards (`excluded_at IS NULL`).
- `achievements`: разблокированные за год, список и самое редкое.
- `clan`: посещённые этапы (`PRESENT`/`LATE`, всего и по типам), голд-дропы, кланы (`UserClanProfile`/`ClanHistory`).
- `personal`: годовая сводка из помесячных слепков личной аналитики (см. `personal.md`); `null`, если нет данных.
- `summary`: события по 12 месяцам, `total_events`/`activity_score`, место (`rank`), `percentile`, первый/последний день активности, самый активный месяц.

`activity_score` — число событий за год (созданный контент, комментарии, звёзды, достижения, голоса в премии, этапы). `percentile` — процент пользователей с меньшим `activity_score` среди всех карточек года.

## Публичное API

### `GET /api/v1/recap/years`

Опубликованные годы.

```json
[{ "year": 2027, "published_at": "2028-01-05T12:00:00.000Z" }]
```

### `GET /api/v1/recap/@me`

Требуется `requireAuth`. Query: `year?` — иначе берётся последний опубликованный год.

Ответ:

```json
{
  "year": 2027,
  "published_at": "2028-01-05T12:00:00.000Z",
  "user": { "id": 1, "username": "user", "name": "User" },
  "data": { "schema_version": 1 }
}
```

### `GET /api/v1/recap/users/:username`

Публичная ссылка. Query: `year?`.

- Доступна только для `PUBLISHED` года.
- Требует `UserSettings.public_profile = true`, иначе `404`.
- Секция `personal` возвращается только при `PersonalProfile.is_public = true`.

Ошибки: `404 { "error": "recap_unavailable", "code": "recap_unavailable" }`.

## Админка

Все эндпоинты под `/api/v1/admin/recaps`, требуют `recap:manage` (permission выдаётся роли через админку).

| Метод | Путь | Описание |
| ----- | ---- | -------- |
| `GET` | `/admin/recaps` | Список лет со статусами и количеством карточек |
| `GET` | `/admin/recaps/:year` | Состояние года, ошибка генерации, даты |
| `POST` | `/admin/recaps/:year/generate` | Запуск/перегенерация в фоне (`202`). Нельзя для `PUBLISHED` и незавершённого года |
| `POST` | `/admin/recaps/:year/approve` | `REVIEW → PUBLISHED` |
| `POST` | `/admin/recaps/:year/unpublish` | `PUBLISHED → REVIEW`, только роль `owner` |
| `GET` | `/admin/recaps/:year/users` | Поиск/пагинация карточек (`q`, `limit`, `offset`, `sort=score\|username`) |
| `GET` | `/admin/recaps/:year/users/:userId` | Предпросмотр полной карточки до публикации |

Статусы: `DRAFT → GENERATING → REVIEW → PUBLISHED`; ошибка генерации → `FAILED` с `generation_error` (повторный `generate` перезапускает). Зависший `GENERATING` старше часа можно перезапустить.

Генерация пишет строки в `user_recaps` чанками; при перегенерации старые строки года удаляются. Несколько параллельных запусков защищены условным переходом статуса.

## Крон

`recapYearAutoGenerate` — `0 4 1-7 1 *`, `Europe/Moscow`: для предыдущего МСК-года (`>= 2027`) создаёт запись и запускает генерацию, если года нет или он в `DRAFT`/`FAILED`. `REVIEW`/`PUBLISHED` не трогает.

## Модели

- `recap_years`: `year` (PK), `status`, `period_start`, `period_end`, `users_count`, `generation_started_at`, `generated_at`, `generation_error`, `approved_by`, `approved_at`.
- `user_recaps`: `year`, `user_id` (уникально `[year, user_id]`), `data Json`, `activity_score`.
