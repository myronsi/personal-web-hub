# Example service on service-kit

A minimal skeleton that shows how a service is put together. It is **not** the records
service (lane B builds that in `services/records`); it borrows the name `records` only
because events must be published by the service their subject names.

- `src/app.module.ts` — root module: `ServiceKitModule.forRoot({ config })` + own controllers/providers.
- `src/records.controller.ts` — REST under `/v1`, zod validation, a transaction that writes
  the row and the outbox event together, `ProblemError` for 404.
- `src/memory-events.handler.ts` — an idempotent event handler registered in `onModuleInit`.
- `src/openapi.ts` — OpenAPI 3.1 document from the zod schemas.
- `src/migrate.ts` — migration step, run with the schema owner before the service starts.
- `src/main.ts` — container entry point: the HTTP server.
- `migrations/0001_records.sql` — the service's own tables, unqualified: the migration runner
  sets `search_path` to the service schema.

`src/records.schemas.ts` keeps the request and response schemas next to the example; in a real
service they live in `packages/contracts` (changed in agreement with the COO).

Tests: `test/example-service.test.ts` runs the HTTP surface on PGlite with real SQL and an
in-memory bus; `test/pg-boss-flow.test.ts` runs outbox → pg-boss → consumer end to end.
