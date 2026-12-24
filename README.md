# Personal Web Hub

Самостоятельно размещаемое приложение для одного пользователя: записи, документы, встречи,
цели, напоминания и AI-чат в одном месте. Работает на одном VPS в Docker Compose и доступно
только через Tailscale. Лицензия — [AGPL-3.0](LICENSE).

Технический фундамент (стек, границы сервисов, контракты, безопасность) описан в документе
проекта; решения уровня кода — в [`documentation/adr/`](documentation/adr/).

## Структура

```
apps/hub-app/        клиент на Tauri 2 (Android, Windows, Linux) — в работе
services/            auth, ai, records, notifications (NestJS) — в работе
packages/contracts/  zod-схемы: конверт и события, ошибки RFC 9457, заголовки, OpenAPI
packages/service-kit/ основа сервисов: outbox, pg-boss, потребители, логи, auth-guard, /healthz
packages/crypto/     шифрование локальных данных (XChaCha20-Poly1305, Argon2id, HKDF)
infrastructure/      compose.yaml, Postgres + pgvector, Traefik, локальная модель
documentation/adr/   записи архитектурных решений
```

## Сборка и проверки

Нужен Node.js 24. pnpm ставить не обязательно — его версию задаёт `packageManager`,
а запускает corepack:

```sh
corepack pnpm install
corepack pnpm build
corepack pnpm test              # юнит-тесты и SQL-тесты на PGlite, без Docker
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm format:check
corepack pnpm test:integration  # тесты с настоящим Postgres; без Docker пропускаются
```

Задачи запускает Turborepo. Если turbo не может стартовать (например, не находит бинарник
pnpm, когда pnpm есть только через corepack), скрипт `scripts/run-task.mjs` выполняет те же
задачи через `pnpm -r` в порядке зависимостей. Упавшая задача на этот путь не переключает
(ADR 028).

## Запуск инфраструктуры

```sh
cp .env.example .env
docker compose --env-file .env -f infrastructure/compose.yaml --profile core config
docker compose --env-file .env -f infrastructure/compose.yaml --profile core up -d
```

Профиль `core` — Traefik и Postgres + pgvector, профиль `llm` — локальная модель (только если
есть файл модели), в профиль `services` каждый сервис добавляется вместе со своим Dockerfile. Порты публикуются только на `HUB_BIND_ADDRESS`
(адрес Tailscale или `127.0.0.1`). Переменные и конфигурация описаны в
[infrastructure/README.md](infrastructure/README.md).

## Безопасность

Секреты в репозиторий не попадают: `.env` в `.gitignore`, gitleaks в CI и в pre-commit-хуке
(`corepack pnpm hooks:install`, нужен установленный gitleaks). Об уязвимостях — только через
приватный канал, см. [SECURITY.md](SECURITY.md).
