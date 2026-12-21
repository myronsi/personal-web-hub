# ADR 038 — CI и поиск секретов

Статус: принято · 2026-12-22

## Решение

- `.github/workflows/ci.yml`: `permissions: {}` на уровне workflow, `contents: read` у задач,
  без `pull_request_target`, `persist-credentials: false`, действия закреплены по SHA
  (`actions/checkout` v7.0.1, `actions/setup-node` v7.2.0). pnpm — через corepack.
- Задачи: format, lint, typecheck, test (на PR — `turbo --affected`), интеграционные тесты,
  gitleaks. Шаги не печатают окружение и ответы сервисов.
- **gitleaks** — официальный бинарник v8.30.1 с GitHub Releases, SHA-256 сверяется перед
  запуском, `--redact` скрывает находки в публичном логе; конфиг `.gitleaks.toml` расширяет
  стандартные правила.
- Локально — pre-commit-хук **lefthook** (`lefthook.yml`), включается вручную:
  `pnpm hooks:install`. Без установленного gitleaks хук отказывает в коммите, а не пропускает
  проверку. Build-скрипт lefthook запрещён (`allowBuilds`), хук сам не ставится.
- Workflow внешнего heartbeat — не в этой фазе.

## Почему

Логи CI публичны; минимальные права и закреплённые действия защищают от подмены тегов.
`gitleaks-action` требует лицензию для организаций и добавляет сторонний код в цепочку;
бинарник с проверкой хэша проще и прозрачнее. Хук не ставится автоматически: в worktree
каталог `.git/hooks` общий для всех копий, а на Windows с SAC неподписанные бинарники
(lefthook, gitleaks) могут блокироваться.

## Отвергнутые варианты

- Husky с автоустановкой в `prepare`: магия при `pnpm install`.
- Скачивание gitleaks без проверки хэша или `curl | sh`.
