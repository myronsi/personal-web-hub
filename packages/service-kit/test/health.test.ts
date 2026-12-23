import { HealthReportSchema } from '@hub/contracts';
import { describe, expect, it } from 'vitest';
import {
  databaseHealthCheck,
  outboxHealthCheck,
  PgOutboxStore,
  queueHealthCheck,
  runHealthChecks,
  runMigrations,
  serviceKitMigrations,
  type HealthCheck,
} from '../src/index.js';
import { InMemoryBus } from '../src/testing/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

const identity = { service: 'records', version: '1.2.3' };

async function outboxDb(pendingAgeMinutes?: number) {
  const db = await PgliteDatabase.create('records');
  await runMigrations({ db, migrations: serviceKitMigrations });
  if (pendingAgeMinutes !== undefined) {
    await db.query(
      `INSERT INTO outbox (id, type, version, payload, created_at)
       VALUES ('0193f2a4-7c1e-7000-8000-000000000001', 'records.record.created', 1, '{}'::jsonb,
               now() - make_interval(mins => $1))`,
      [pendingAgeMinutes],
    );
  }
  return db;
}

describe('health report', () => {
  it('is ok with an empty outbox and queue, and matches the contract', async () => {
    const db = await outboxDb();
    const report = await runHealthChecks(
      [
        databaseHealthCheck(db),
        outboxHealthCheck(new PgOutboxStore(db)),
        queueHealthCheck(new InMemoryBus()),
      ],
      identity,
    );
    expect(HealthReportSchema.parse(report)).toMatchObject({
      status: 'ok',
      service: 'records',
      version: '1.2.3',
      checks: { database: 'ok', outbox: 'ok', queue: 'ok' },
      outbox: { pending: 0, oldestPendingAgeSeconds: null },
      queue: { queued: 0, oldestQueuedAgeSeconds: null },
    });
    await db.close();
  });

  it('is degraded when the oldest unsent event waits longer than the limit', async () => {
    const db = await outboxDb(10);
    const report = await runHealthChecks([outboxHealthCheck(new PgOutboxStore(db), 300)], identity);
    expect(report.status).toBe('degraded');
    expect(report.checks.outbox).toBe('degraded');
    expect(report.outbox?.pending).toBe(1);
    expect(report.outbox?.oldestPendingAgeSeconds).toBeGreaterThanOrEqual(600);
    await db.close();
  });

  it('stays ok for a fresh unsent event', async () => {
    const db = await outboxDb(0);
    const report = await runHealthChecks([outboxHealthCheck(new PgOutboxStore(db), 300)], identity);
    expect(report.status).toBe('ok');
    expect(report.outbox?.pending).toBe(1);
    await db.close();
  });

  it('is degraded, not failed, when a non-critical signal cannot be read', async () => {
    const broken: HealthCheck = {
      name: 'queue',
      critical: false,
      check: () => Promise.reject(new Error('bus down')),
    };
    const report = await runHealthChecks([broken], identity);
    expect(report).toMatchObject({ status: 'degraded', checks: { queue: 'fail' } });
  });

  it('fails when a critical check fails or times out', async () => {
    const slow: HealthCheck = {
      name: 'database',
      check: () => new Promise(() => undefined),
    };
    const report = await runHealthChecks([slow], { ...identity, timeoutMs: 20 });
    expect(report).toMatchObject({ status: 'fail', checks: { database: 'fail' } });
  });
});
