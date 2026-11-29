# Горячий аукцион UNO

`/ws` — WebSocket-шлюз вне `/api/v1`; первый топик — `hot-auction`. Обычный [HTTP-аукцион EXBO](auction.md) не изменился.

## Подключение и сообщения

- В браузере подключайтесь к `/ws` на том же origin, что и приложение. Авторизация использует `access_token` из cookie. Если он истёк, сначала обновите его через `/api/v1/auth/refresh`, затем переподключитесь. `refresh_token` сам по себе не даёт доступа к WS.
- Для небраузерных клиентов допустим `wss://<host>/ws?token=<access_token>`. Не записывайте query string `/ws` в журналы прокси. Сторонний браузерный `Origin` отклоняется до upgrade с HTTP 403.
- После `ready` отправьте подписки; после переподключения повторите их. Поддерживайте соединение сообщением `ping` (например, каждые 25–30 с), на него сервер отвечает `pong`.
- Коды закрытия: `4401` — нет действующего доступа; `4403` — сервис отключён, превышен лимит, изменена политика или администратор завершил соединение; `1013` — клиент не успевает принимать сообщения.

Клиент отправляет:

```jsonc
{ "type": "subscribe", "topic": "hot-auction", "region": "ru", "itemId": "<id предмета из каталога>" }
{ "type": "unsubscribe", "topic": "hot-auction", "region": "ru", "itemId": "<тот же id>" }
{ "type": "ping" }
```

Сервер отвечает `ready` с `userId` и `limits.hotAuctionItems`, затем `subscribed` с `topic`, `region`, `itemId`, `gameId`, или `unsubscribed` с `topic`, `region`, `itemId`. Если регион не указан, берётся первый разрешённый регион на момент подключения. Лимит по умолчанию — две подписки `(region, itemId)` на соединение. Повтор той же подписки возвращает подтверждение и свежий снапшот без нового запроса. Ошибки (`type: "error"`) содержат `code`, `message` и, если известно, `topic`/`region`/`itemId`: `BAD_REQUEST`, `ITEM_NOT_FOUND`, `LIMIT_EXCEEDED` или `UPSTREAM_ERROR`.

```jsonc
{
  "type": "lots", "topic": "hot-auction", "region": "ru",
  "itemId": "<id каталога>", "gameId": "11205",
  "observedAt": "2026-11-28T12:00:00.000Z",
  "cachedAt": "2026-11-28T12:00:01.000Z", "ttlMs": 15000,
  "total": 0, "lots": []
}
```

`observedAt` — время наблюдения UNO, когда оно доступно; `cachedAt` — время загрузки в кэш. Срок свежести отсчитывается от `cachedAt`. Backend запрашивает первую страницу (до 100 записей) и использует ту же нормализацию и отсечку лотов моложе 5 минут, что и `/api/v1/uno/auction/lots`. `total` — количество лотов после фильтрации этой страницы, не полный объём аукциона.

## Кэш и маппинг

Backend сопоставляет короткий `apiId` из каталога с числовым `clientId`, который требует UNO. `bun run scripts/hot-auction-mapping.ts` строит статическую таблицу из всех пар в `stalzone-item-ids/client/listing.json` и сверяет кодировку base-24 с манифестом каталога. `--check` проверяет, что таблица актуальна. При коллизии числовой строки приоритет у `apiId` каталога. Ручные алиасы хранятся только в `src/data/hot-auction-aliases.json`; запасной источник — локальный listing snapshot с явной отметкой `uno: true`. Несколько ID каталога могут вести на один канал `(region, gameId)`. На канал выполняется один запрос и его результат рассылается всем подписчикам с их исходным `itemId`.

Свежий результат сначала берётся из памяти, затем из Redis (`hot-auction:lots:<region>:<gameId>:100:0:0`). При промахе запрос к UNO начинается после случайной задержки. Цикл обновления — TTL плюс эта задержка; при ошибке интервал увеличивается экспоненциально, по умолчанию до 120 секунд плюс джиттер. Канал без зрителей перестаёт опрашивать UNO и удаляется через 30 секунд. При медленном соединении сервер не копит историю: ждёт освобождения буфера с одним последним сообщением на подписку.

## CRM

Под `/api/v1/admin/hot-auction`; нужны действующая сессия и право `user:manage`.

- `GET /stats`: подключения, уникальные авторизованные пользователи, активные каналы, запросы к UNO за текущую секунду и последнюю минуту, cache hit/miss, ошибки, отброшенные сообщения, средняя задержка запроса.
- `GET /connections`: `limit`, `offset`; фильтры `topic`, `region`, `user`. Ответ `{ connections, total, limit, offset }`.
- `DELETE /connections/:id`: завершить подключение (код `4403`); можно передать `{"reason":"..."}`. Причина сохраняется в аудите.
- `GET /config`, `PATCH /config`: состояние, авторизация, TTL, диапазон джиттера, лимиты, разрешённые регионы и ID предметов (`allowed_items: []` — все предметы). PATCH принимает частичное изменение, проверяет значения и сразу применяет их к локальным соединениям. Изменение записывается в аудит.

## Развёртывание

Примените миграцию через `bun run db:deploy`. Настройки из БД имеют приоритет над переменными окружения; `HOT_AUCTION_ENABLED=false` отключает канал независимо от CRM.

| Переменная | По умолчанию |
| --- | --- |
| `HOT_AUCTION_ENABLED` | `true` |
| `HOT_AUCTION_WS_MAX_PAYLOAD` | `4096` байт |
| `HOT_AUCTION_TTL_MS` | `15000` |
| `HOT_AUCTION_JITTER_MIN_MS` / `HOT_AUCTION_JITTER_MAX_MS` | `500` / `2500` |
| `HOT_AUCTION_MAX_ITEMS_PER_CONN` | `2` |
| `HOT_AUCTION_MAX_CONNECTIONS` / `HOT_AUCTION_MAX_CONNS_PER_USER` | `0` (без лимита) |
| `HOT_AUCTION_MAX_CHANNELS` | `500` (`0` — без лимита) |
| `HOT_AUCTION_HEARTBEAT_MS` | `30000` |

`UNO_RPS_THRESHOLD` также ограничивает частоту запросов hot-auction из одного процесса (`0` — без ограничения). Метрики `hot_auction_*` публикуются в `/api/v1/metrics`; правила Prometheus — `monitoring/hot-auction.yml`.

В nginx на origin фронтенда направьте `/ws` на тот же backend, что и `/api/v1/`. Например:

```nginx
location = /ws {
    proxy_pass http://stalhub_backend;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 120s;
    access_log off;
}
```

Hub, ограничитель запросов и CRM-список работают в рамках одного backend-процесса. Redis-кэш общий, но распределённая блокировка, pub/sub и агрегирование подключений между процессами не входят в MVP.
