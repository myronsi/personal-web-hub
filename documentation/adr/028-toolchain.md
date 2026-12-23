# ADR 028 — Инструменты сборки и проверки

Статус: принято · 2026-12-22 · дополнено 2026-12-23 · уточняет ADR 001

## Решение

- **TypeScript 6.0** (последняя версия на JS), строгий `tsconfig.base.json` (`strict`,
  `noUncheckedIndexedAccess`, `noImplicitOverride`).
- Пакеты — **ESM** (`"type": "module"`, `module: NodeNext`), сборка `tsc` в `dist/`.
  Node 24 умеет `require(esm)`, поэтому сервис на CommonJS тоже может их подключить.
- **Vitest 5** — тест-раннер. Декораторы NestJS с метаданными в тестах компилирует
  встроенный в Vite 8 oxc (`oxc.decorator.legacy + emitDecoratorMetadata`).
- **ESLint 10** (flat config, `typescript-eslint` strict-type-checked) + **Prettier**.
- **pnpm 12** через corepack (`packageManager`). Оставлены его политики цепочки поставок:
  минимальный возраст релиза (слишком свежие версии не ставятся) и запрет build-скриптов
  зависимостей по умолчанию (`allowBuilds` в `pnpm-workspace.yaml`, всё запрещено).
- Корневые `build/test/lint/typecheck` идут через **Turborepo**; `scripts/run-task.mjs`
  откатывается на `pnpm -r --sort run` (с предварительной сборкой) **только при сбое старта
  turbo**: собственная строка turbo `x Unable to find package manager binary` или
  `spawn… <путь к turbo> EPERM|EACCES|UNKNOWN` до вывода первой задачи (строки задач turbo
  начинает с `<пакет>:<задача>: `), либо сам процесс не запустился с этими кодами. Та же
  фраза в выводе задачи не считается (`scripts/turbo-startup.mjs`). Упавшая задача сборки,
  линтера или теста — не повод для отката: код возврата остаётся красным.

## Почему

- `typescript-eslint` 8 поддерживает TypeScript только `< 6.1`; TypeScript 7 (нативный)
  пока нельзя проверять типизированными правилами линтера.
- На машине разработки turbo 2.11.17 запускается, но до первой задачи падает с
  `Unable to find package manager binary`: pnpm здесь есть только через corepack (shim
  `corepack enable` во временном каталоге в PATH не помог; проверено 2026-12-23). Поэтому
  откат на `pnpm -r` — основной путь на этой машине; в CI turbo работает. Откат узкий, чтобы
  он не прятал настоящие падения: проверено, что тест, упавший нарочно, даёт exit 1.
- Нативный модуль SWC на машине разработки не загружается, поэтому декораторы в тестах
  собирает oxc.
- ESM — формат, в котором выходят `@noble/*`, `jose`, `uuid`; один формат на весь репозиторий.

## Отвергнутые варианты

- TypeScript 7: нет поддержки в `typescript-eslint`.
- `unplugin-swc` для декораторов в тестах: нативный модуль блокируется на Windows с SAC.
- Отключить проверку возраста релизов в pnpm: ослабляет защиту от скомпрометированных пакетов.
