# ADR 037 — Конфигурация Docker Compose

Статус: принято · 2026-12-22 · дополнено 2026-12-23 по ревью M0 · уточняет ADR 004 и раздел «Развёртывание»

## Решение

- Traefik читает метки контейнеров через **прокси Docker-сокета**
  (`tecnativa/docker-socket-proxy`, только чтение контейнеров/сетей/событий); сам сокет у
  Traefik не смонтирован.
- Сети: `public` (только опубликованный порт Traefik), `edge` (internal, Traefik ↔ сервисы),
  `backend` (internal, сервисы ↔ Postgres и модель), `socket` (internal, Traefik ↔ прокси);
  `egress` (выход в интернет только у ai и notifications) добавляется вместе с этими сервисами.
- Порт Traefik — `${HUB_BIND_ADDRESS:-127.0.0.1}:${HUB_HTTP_PORT:-8080}`; Postgres и модель
  портов не публикуют. Лимит памяти у каждого контейнера, json-file 3×50 МБ,
  `no-new-privileges`, у сервисов и Traefik `read_only` и `cap_drop: ALL`.
- **Буферизация тел в Traefik.** Middleware `hub-body-limit` (`buffering`, до 10 МиБ)
  держит в памяти тело запроса и ответа до 1 МиБ, а большее пишет во временный файл в
  `/tmp`. Файловая система Traefik только для чтения, поэтому у него `tmpfs: /tmp:size=64m`
  (несколько одновременных тел по 10 МиБ). tmpfs занимает память контейнера, поэтому лимит
  памяти Traefik поднят со 128 до 192 МиБ. В `hub-secure` буферизация стоит **после**
  ForwardAuth (`… → hub-forward-auth → hub-body-limit → hub-strip-credentials`): тело
  буферизуется только после проверки токена. В `hub-secure-stream` буферизации нет (SSE). В
  `hub-public` ForwardAuth нет, буферизация остаётся до ответа сервиса, `/tmp` нужен и ей.
  Ревью M0, В-н1; на настоящем Traefik с ответом больше 1 МиБ проверяет Tester.
- Образы: `traefik:v3.8.3`, `pgvector/pgvector:0.8.7-pg18-trixie` (том на
  `/var/lib/postgresql`, как требуют образы Postgres 18). Локальная модель — сервер
  **llama.cpp** (OpenAI-совместимый API), образ задаётся `LLAMA_CPP_IMAGE`.
- Пока образы закреплены тегом. **При первом развёртывании все образы закрепляются по digest**
  (`image: traefik:v3.8.3@sha256:…`), digest берётся из `docker compose pull` на сервере и
  записывается в compose одним коммитом; обновление образа — смена тега и digest вместе.
  Плавающий тег `llama.cpp:server` заменяется конкретной сборкой там же.
- Переменные окружения — из корневого `.env`: `docker compose --env-file .env -f
infrastructure/compose.yaml …`. В compose нет `${VAR:?}`, чтобы `config` проходил без
  `.env`; пустые пароли отвергают сам Postgres и init-скрипт.

## Почему

Сокет Docker равен root на хосте; прокси сокращает поверхность до чтения. Внутренние сети
не дают сервисам выхода в интернет, кроме тех, кому он нужен по документу.

## Отвергнутые варианты

- Монтировать `/var/run/docker.sock` в Traefik (даже `:ro` не ограничивает API).
- Только file-провайдер Traefik без меток: противоречит ADR 004.
- Ollama: удобнее управление моделями, но тяжелее; можно заменить, API тот же.
