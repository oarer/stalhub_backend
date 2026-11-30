# Синхронизация личных сборок

**Приватное облачное хранилище сборок калькулятора. Не связано с публичными [билдами](builds.md) и не публикует их.**

Каждый пользователь видит только свои записи. Данные хранятся в отдельной таблице `build_sync` (составной ключ `user_id` + `build_id`), а не в `builds`. Лимит — **10 сборок на пользователя**. Создание, изменение и удаление идут через ревизии (optimistic concurrency).

Все методы требуют авторизации (`requireAuth`). Ответы отдаются с `Cache-Control: private, no-store`.

---

## Объекты

```ts
type SavedBuild = {
  id: string          // uuid локальной сборки, создаётся на клиенте
  name: string        // до 500 символов
  build: BuildData    // формат src/types/build.type.ts фронтенда
  defaults: object    // BuildDefaults (art.percent, art.potential, armor.level, sicknessDisplay)
  apiBuildId?: string | number // id опубликованного билда, если сборка публиковалась
  tags?: string[]     // до 20 тегов, каждый до 32 символов
  createdAt: number   // мс, сохраняется как есть
  updatedAt: number   // мс, сохраняется как есть
}

type SyncBuild = SavedBuild & { revision: number }
```

`build` валидируется частично: проверяются `arts` (до 15, `percent`/`potential` — конечные числа, `quality_class` из `ArtQuality`), `boost` (до 24 записей), `armor`, `container` (до 64 слотов), `reaction`, `sickness` (до 10 записей). Незнакомые ключи (например, будущие поля презентации) сохраняются без изменений. Старые локальные сборки с camelCase-полями артефактов (`instanceId`, `itemId`, `selectedStats`, `qualityClass`) принимаются и нормализуются в snake_case. Предел сериализованных `build` + `defaults` — 128 КиБ.

---

## `GET /api/v1/build-sync`

Список всех сборок пользователя.

### Тело ответа

```jsonc
{
  "builds": [
    {
      "id": "4d1a...",
      "name": "Сборка",
      "build": { "arts": [], "boost": {}, "armor": null, "container": null },
      "defaults": { "art": { "percent": 85, "potential": 0 } },
      "apiBuildId": "a1b2c3d4",
      "tags": ["fat"],
      "createdAt": 1764300000000,
      "updatedAt": 1764300000000,
      "revision": 3
    }
  ]
}
```

Сортировка — по `createdAt`, затем по `id`.

### Возможные ошибки

- **401** — не авторизован.

---

## `PUT /api/v1/build-sync/:id`

Создание (`revision: null`) или обновление сборки.

### Тело запроса

```jsonc
{ "build": { /* SavedBuild */ }, "revision": 3 }
```

`id` в пути должен совпадать с `build.id` (иначе **422**).

- `revision: null` — только создание новой сборки. Существующий `id` даёт **409** `BUILD_SYNC_CONFLICT`.
- `revision: <число>` — обновление; число должно совпадать с текущей `revision` записи. Успех увеличивает `revision` на 1.
- Отсутствующая (в т.ч. удалённая) сборка при непустом `revision` — **409** `BUILD_SYNC_CONFLICT`.
- Создание сверх лимита 10 — **409** `BUILD_SYNC_LIMIT`.

Лимит проверяется в транзакции под advisory-локом на пользователя, поэтому параллельные создания не могут превысить его. Обновление существующей сборки лимит не расходует.

### Тело ответа

```jsonc
{ "build": { /* SyncBuild */ } }
```

### Возможные ошибки

- **400** — XSS в `name`/`tags`.
- **401** — не авторизован.
- **409** — `BUILD_SYNC_CONFLICT` или `BUILD_SYNC_LIMIT`.
- **422** — невалидный payload, несовпадение `id` или превышение размера.

---

## `DELETE /api/v1/build-sync/:id`

Удаление сборки по текущей ревизии.

### Тело запроса

```jsonc
{ "revision": 3 }
```

### Тело ответа

`204 No Content`.

Несовпадающая ревизия для существующей сборки — **409** `BUILD_SYNC_CONFLICT`. Отсутствующий `id` удаляется идемпотентно — **204**.

### Возможные ошибки

- **401** — не авторизован.
- **409** — `BUILD_SYNC_CONFLICT`.

---

## Хранение и миграции

Модель `BuildSync` в `prisma/schema.prisma`, таблица `build_sync`, миграция `prisma/migrations/20261129195021_add_build_sync`. Удаление пользователя каскадно удаляет его сборки. Поле `synced_at` — серверное время последней записи, клиенту не отдаётся.
