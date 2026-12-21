import type { Migration } from './migrations.js';

/**
 * Tables service-kit needs in every service schema. Run them before the service's own
 * migrations: `runMigrations({ db, migrations: [...serviceKitMigrations, ...own] })`.
 * They are unqualified and land in the service schema through search_path.
 */
export const serviceKitMigrations: readonly Migration[] = [
  {
    id: 'service-kit/0001_outbox',
    sql: `
CREATE TABLE outbox (
  id uuid PRIMARY KEY,
  type text NOT NULL,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text
);
CREATE INDEX outbox_pending_idx ON outbox (next_attempt_at, created_at) WHERE sent_at IS NULL;
CREATE INDEX outbox_sent_idx ON outbox (sent_at) WHERE sent_at IS NOT NULL;
`,
  },
  {
    id: 'service-kit/0002_processed_events',
    sql: `
CREATE TABLE processed_events (
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);
CREATE INDEX processed_events_processed_at_idx ON processed_events (processed_at);
`,
  },
];
