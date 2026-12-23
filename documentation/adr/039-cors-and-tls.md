# ADR 039 — CORS сейчас, TLS в M3

Статус: принято · 2026-12-23 · решение CEO по ревью M0 (В10)

## Решение

- **CORS** включён сейчас middleware `hub-cors` во всех цепочках (`hub-secure`,
  `hub-secure-stream`, `hub-public`). Разрешённые origin берутся из `HUB_CORS_ORIGINS` (список
  через запятую, шаблон Traefik `{{ env "HUB_CORS_ORIGINS" | splitList "," | toJson }}`), `*`
  не используется никогда; пустая переменная не разрешает ни одного origin. Для приложения
  Tauri это `tauri://localhost,http://tauri.localhost`.
- В `accessControlAllowHeaders` есть `Authorization`, `Idempotency-Key`, `If-Match`,
  `Last-Event-ID`, `Traceparent`, `X-Request-Id`; `accessControlAllowCredentials: true` нужен
  для cookie обновления. `hub-cors` стоит до ForwardAuth: preflight-запрос без токена получает
  ответ от Traefik и не доходит до auth.
- **TLS** переносится в M3, до Android-приложения: сертификат Tailscale (`tailscale cert` для
  имени узла), entry point `websecure` в Traefik, HTTP только с переадресацией. До M3 трафик
  идёт по HTTP внутри Tailscale, который сам шифрует канал; десктоп в фазе 2 это не блокирует.

## Почему

WebView Tauri делает `fetch` с собственного origin, без CORS браузерный движок не отдаст ответ
приложению. Android по умолчанию запрещает HTTP без TLS, но Android-клиента до M3 нет, а
сертификат привязан к имени узла Tailscale, которое появится только с сервером.

## Отвергнутые варианты

- `Access-Control-Allow-Origin: *`: вместе с `Authorization` и cookie это открывает API любой
  странице, которую пользователь откроет в браузере на устройстве в Tailnet.
- Список origin в самом файле: он разный для разработки и сервера, а репозиторий публичный.
- Собственный CA для TLS: Tailscale выдаёт доверенные сертификаты без него.
