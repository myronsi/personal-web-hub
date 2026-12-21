# ADR 028 — Инструменты сборки и проверки

Статус: принято · 2026-12-22 · уточняет ADR 001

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
  откатывается на `pnpm -r run` (с предварительной сборкой), если бинарник turbo не стартует.

## Почему

- `typescript-eslint` 8 поддерживает TypeScript только `< 6.1`; TypeScript 7 (нативный)
  пока нельзя проверять типизированными правилами линтера.
- На машине разработки Windows Smart App Control блокирует неподписанные `turbo.exe` и
  нативный модуль SWC; обходить системную политику нельзя, поэтому — откат на pnpm и oxc.
- ESM — формат, в котором выходят `@noble/*`, `jose`, `uuid`; один формат на весь репозиторий.

## Отвергнутые варианты

- TypeScript 7: нет поддержки в `typescript-eslint`.
- `unplugin-swc` для декораторов в тестах: нативный модуль блокируется на Windows с SAC.
- Отключить проверку возраста релизов в pnpm: ослабляет защиту от скомпрометированных пакетов.
