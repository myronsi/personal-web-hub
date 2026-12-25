# Записи архитектурных решений

ADR 001–027 записаны в документе «Personal Web Hub — Технический фундамент». Здесь —
решения уровня кода, начиная с 028. Решение меняется только новой записью, которая
ссылается на старую.

| ADR                                               | Решение                                                                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [028](028-toolchain.md)                           | Инструменты: TypeScript 6.0, ESM, Vitest, ESLint + Prettier, pnpm 12 с политиками цепочки поставок, обёртка turbo |
| [029](029-openapi-from-zod.md)                    | OpenAPI 3.1 из zod через `@asteasolutions/zod-to-openapi`, изоморфные контракты                                   |
| [030](030-event-naming-and-schemas.md)            | Имена и схемы событий: три сегмента, строгие схемы данных, версии                                                 |
| [031](031-gateway-identity-and-service-tokens.md) | Подписанное утверждение личности от ForwardAuth и сервисные JWT на Ed25519                                        |
| [032](032-pg-boss-bus.md)                         | Шина на pg-boss: общая схема `pgboss`, очередь на потребителя, outbox-реле                                        |
| [033](033-database-access-and-migrations.md)      | Доступ к БД через `pg`, собственные SQL-миграции в своей схеме, pgvector в `extensions`                           |
| [034](034-local-encryption.md)                    | Шифрование локальных данных: XChaCha20-Poly1305, Argon2id, HKDF (`@noble/*`)                                      |
| [035](035-logging-and-request-id.md)              | JSON-логи pino, request id и traceparent через AsyncLocalStorage                                                  |
| [036](036-testing-strategy.md)                    | Тесты: юнит + PGlite в `test`, testcontainers в `test:integration`                                                |
| [037](037-compose-hardening.md)                   | Compose: прокси Docker-сокета, сегментация сетей, заготовка llama.cpp                                             |
| [038](038-ci-and-secret-scanning.md)              | CI: действия по SHA, gitleaks-бинарник с проверкой хэша, хук по желанию                                           |
| [039](039-cors-and-tls.md)                        | CORS через `hub-cors` с origin из окружения сейчас, TLS с сертификатами Tailscale в M3                            |
| [040](040-pull-deploys-and-rollback.md)           | Развёртывание: сервер сам забирает образы зелёного `main`, откат по проверкам здоровья                            |
| [041](041-schema-owner-roles.md)                  | Владелец схемы и рабочая роль сервиса, миграции отдельным одноразовым шагом                                       |
| [042](042-strict-token-claims.md)                 | Строгие claims: identity assertion и service token с неизвестным claim отклоняются                                |
| [043](043-token-rotation-and-lock.md)             | Ротация device token на каждом refresh, отзыв при повторе, блокировка 5 кодов за 15 минут                         |
| [044](044-client-generated-record-ids.md)         | Идентификатор новой заметки создаёт клиент, повтор create не делает вторую                                        |
