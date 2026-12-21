# ADR 036 — Стратегия тестов

Статус: принято · 2026-12-22

## Решение

- `pnpm test` — без Docker: юнит-тесты и тесты SQL на **PGlite** (Postgres в WebAssembly,
  в процессе): миграции, outbox, реле, потребитель и даже полный путь outbox → pg-boss →
  потребитель (`fromPglite`). `@hub/service-kit/testing/pglite` даёт `PgliteDatabase`.
- `pnpm test:integration` — **testcontainers** с тем же образом Postgres, что в compose, и
  настоящим init-скриптом: права ролей, изоляция схем, pgvector, шина с ролью `hub_bus`.
  Без Docker-демона набор пропускается с сообщением.
- `@hub/service-kit/testing`: ключи, заголовки ForwardAuth и сервисные токены для тестов,
  `InMemoryBus`, `RecordingDatabase`, `createTestConfig`.
- Данные в тестах только синтетические.

## Почему

PGlite проверяет настоящий SQL Postgres на любой машине и в CI без Docker; то, чего PGlite не
умеет (роли, права, несколько соединений), проверяют интеграционные тесты.

## Ограничение

Интеграционные тесты написаны без локального Docker и ещё не запускались; в CI их задача
не блокирует слияние до первого зелёного прогона.
