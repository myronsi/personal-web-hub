# ADR 038 — CI и поиск секретов

Статус: принято · 2026-12-22 · дополнено 2026-12-23 по ревью M0

## Решение

- `.github/workflows/ci.yml`: `permissions: {}` на уровне workflow, `contents: read` у задач,
  без `pull_request_target`, `persist-credentials: false`, действия закреплены по SHA
  (`actions/checkout` v7.0.1, `actions/setup-node` v7.2.0). pnpm — через corepack.
- Задачи: format, lint, typecheck, test (на PR — `turbo --affected`), интеграционные тесты
  (на каждом PR и блокируют слияние; без Docker в CI — ошибка, ADR 036), gitleaks. Шаги не печатают окружение и ответы сервисов.
- **gitleaks** — официальный бинарник v8.30.1 с GitHub Releases, SHA-256 сверяется перед
  запуском, `--redact` скрывает находки в публичном логе; конфиг `.gitleaks.toml` расширяет
  стандартные правила. Наш конфиг исключает только `LICENSE` и строки lockfile вида
  `resolution: {integrity: sha512-…}` (`regexTarget = "line"`), а не весь `pnpm-lock.yaml`.
- Встроенный конфиг gitleaks 8.30.1 (`useDefault = true`, его оставляем) сам исключает
  `pnpm-lock.yaml` по пути. Поэтому отдельный шаг CI копирует lockfile во временный каталог
  под именем `lockfile-copy.yaml` и сканирует его `gitleaks dir` с нашим конфигом; то же
  делает pre-commit-хук `gitleaks-lockfile`, когда lockfile в коммите. Проверка
  2026-12-23: строка `resolution: {tarball: https://registry.example.test/pkg.tgz?token=ghp_…}`,
  дописанная в копию lockfile, находится (`github-pat`, exit 1); чистый lockfile проходит
  (exit 0); тот же файл с токеном под именем `pnpm-lock.yaml` gitleaks пропускает.
- Копия проверяет только lockfile на голове. Историю lockfile в PR сканирует ещё один шаг:
  `git log -p "<base>..HEAD" -- pnpm-lock.yaml | gitleaks stdin` (у `stdin` нет фильтра по
  имени файла; без PR база — `HEAD~1`). Проверка 2026-12-23: токен, добавленный в lockfile
  одним коммитом и убранный следующим, находится (exit 1), а шаг с копией его не видит; на
  истории ветки — exit 0.
- Локально — pre-commit-хук **lefthook** (`lefthook.yml`), включается вручную:
  `pnpm hooks:install`. Без установленного gitleaks хук отказывает в коммите, а не пропускает
  проверку. Build-скрипт lefthook запрещён (`allowBuilds`), хук сам не ставится.
- **Внешний heartbeat перенесён в M3** решением CEO (ревью M0, В9), вместе с TLS и до
  Android: workflow с `permissions: {}`, `tailscale/github-action` по SHA, вывод только
  OK/FAIL, адрес и узел в secrets, уведомление через ntfy. В M0 его нет.

## Почему

Логи CI публичны; минимальные права и закреплённые действия защищают от подмены тегов.
`gitleaks-action` требует лицензию для организаций и добавляет сторонний код в цепочку;
бинарник с проверкой хэша проще и прозрачнее. Хук не ставится автоматически: в worktree
каталог `.git/hooks` общий для всех копий, а на Windows с SAC неподписанные бинарники
(lefthook, gitleaks) могут блокироваться.

## Отвергнутые варианты

- Husky с автоустановкой в `prepare`: магия при `pnpm install`.
- Скачивание gitleaks без проверки хэша или `curl | sh`.
