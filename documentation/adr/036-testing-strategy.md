# ADR 036 — Стратегия тестов

Статус: принято · 2026-12-22 · дополнено 2026-12-23 по ревью M0

## Решение

- `pnpm test` — без Docker: юнит-тесты и тесты SQL на **PGlite** (Postgres в WebAssembly,
  в процессе): миграции, outbox, реле, потребитель и даже полный путь outbox → pg-boss →
  потребитель (`fromPglite`). `@hub/service-kit/testing/pglite` даёт `PgliteDatabase`.
- `pnpm test:integration` — **testcontainers** с тем же образом Postgres, что в compose, и
  настоящим init-скриптом: права ролей, изоляция схем, pgvector, шина с ролью `hub_bus`.
  Docker ищет `globalSetup` (`test/integration/docker.global-setup.ts`) до запуска тестов.
  Локально без Docker набор пропускается, а причина печатается в stderr строкой
  `[test:integration] SKIPPED: …` — её не перехватывает vitest. В CI (`CI` задана) отсутствие
  Docker — ошибка: пропуск там выглядел бы как зелёный прогон.
- `@hub/service-kit/testing`: ключи, заголовки ForwardAuth и сервисные токены для тестов,
  `InMemoryBus`, `RecordingDatabase`, `createTestConfig`.
- Данные в тестах только синтетические.

## Почему

PGlite проверяет настоящий SQL Postgres на любой машине и в CI без Docker; то, чего PGlite не
умеет (роли, права, несколько соединений), проверяют интеграционные тесты.

## Ограничение

Первый локальный прогон на Docker 29.8 прошёл 2026-12-23 (5 тестов). В CI задача
интеграционных тестов запускается на каждом PR и пока не блокирует слияние
(`continue-on-error`); флаг убирается отдельным коммитом после первого зелёного прогона в CI,
до слияния ветки.
