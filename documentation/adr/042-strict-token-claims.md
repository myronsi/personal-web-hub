# ADR 042 — Строгие claims в identity assertion и service token

Статус: принято · 2026-12-25 · решение COO от 2026-12-25 (#4, из ревью #5)

## Решение

- `IdentityAssertionClaimsSchema` и `ServiceTokenClaimsSchema` в `@hub/contracts` — это
  `z.strictObject`. Токен с любым claim сверх перечисленных отклоняется, и сервис отвечает 401.
- Identity assertion с `act` отклоняется, а не принимается молча с отброшенным `act`.
- Вложенный `act` в service token тоже строгий: `act` с ключом сверх `sub`, в том числе цепочка
  `act.act`, отклоняется.
- auth выпускает identity assertions только через `TokenIssuer.issueIdentityAssertion`, который
  никогда не ставит `act`. Тест auth проверяет, что ни access token, ни assertion из
  `/v1/auth/verify` не содержат `act`.

## Почему

До этого guard разбирал claims через `z.object`, а он выбрасывает неизвестные поля. Assertion
пользователя с `act` принималась как обычная assertion этого пользователя. Прав это не давало,
но код, который однажды прочитает `act` из principal, получил бы поле, которое никто не
проверял. Строгая схема сразу выдаёт выпускающую сторону, которая подписывает лишнее, и
закрывает путаницу двух видов токенов: `did` в service token или `scope` в assertion больше не
проходят.

## Цена

Новый claim требует сначала изменить схему в `@hub/contracts` и выпустить всех проверяющих, и
только потом его выпускать. При одной кодовой базе и одном выпуске это одно изменение.
