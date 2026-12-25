import { Test } from '@nestjs/testing';
import { pino } from 'pino';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DATABASE, EVENT_BUS, migrate, PgDatabase, ServiceKitModule } from '../src/index.js';
import { createTestConfig, InMemoryBus } from '../src/testing/index.js';
import { DatabaseUnavailableError } from '../src/db/errors.js';
import { toProblem } from '../src/problem/problem.filter.js';

function databaseFailingOn(failures: Record<string, Error>) {
  const db = new PgDatabase({
    connectionString: 'postgres://svc:test-only@localhost:5432/hub',
    schema: 'records',
    logger: pino({ level: 'silent' }),
  });
  const client = {
    query: vi.fn((text: string) => {
      const failure = failures[text];
      return failure ? Promise.reject(failure) : Promise.resolve({ rows: [], rowCount: 0 });
    }),
    release: vi.fn(),
  };
  Object.assign(db.pool, { connect: () => Promise.resolve(client) });
  const write = () => db.transaction((tx) => tx.query('UPDATE records SET revision = 2'));
  const sent = () => client.query.mock.calls.map(([text]) => text);
  return { client, write, sent };
}

const unanswered = () => new Error('Query read timeout');

async function configWithLimit(queryTimeoutMs: number) {
  const { config } = await createTestConfig('records');
  config.database = { ...config.database, queryTimeoutMs };
  return config;
}

describe('client-side query limit', () => {
  it('gives the pool of the module the configured limit', async () => {
    const config = await configWithLimit(1500);
    const moduleRef = await Test.createTestingModule({
      imports: [ServiceKitModule.forRoot({ config })],
    })
      .overrideProvider(EVENT_BUS)
      .useValue(new InMemoryBus())
      .compile();

    expect(moduleRef.get<PgDatabase>(DATABASE).pool.options.query_timeout).toBe(1500);
    await moduleRef.close();
  });

  it('runs migrations on a pool without the limit', async () => {
    let limit: unknown;
    const transaction = vi.spyOn(PgDatabase.prototype, 'transaction').mockImplementation(function (
      this: PgDatabase,
    ) {
      limit = this.pool.options.query_timeout;
      return Promise.resolve([] as never);
    });

    onTestFinished(() => {
      transaction.mockRestore();
    });

    await migrate(await configWithLimit(1500));

    expect(limit).toBe(0);
  });

  it('says the write may apply when COMMIT is not answered', async () => {
    const { client, write, sent } = databaseFailingOn({ COMMIT: unanswered() });

    const error = await write().catch((failure: unknown) => failure);

    expect(error).toMatchObject({ code: 'ETIMEDOUT', writeMayApply: true });
    expect(sent()).not.toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    expect(toProblem(error).problem).toMatchObject({
      status: 503,
      detail: 'The change may or may not have been saved. Read the record before retrying.',
    });
  });

  it('discards the connection without ROLLBACK when a statement is not answered', async () => {
    const { client, write, sent } = databaseFailingOn({
      'UPDATE records SET revision = 2': unanswered(),
    });

    const error = await write().catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(DatabaseUnavailableError);
    expect(error).toMatchObject({ writeMayApply: false });
    expect(toProblem(error).problem).not.toHaveProperty('detail');
    expect(sent()).toEqual(['BEGIN', 'UPDATE records SET revision = 2']);
    expect(client.release).toHaveBeenCalledWith(error);
  });

  it('discards the connection when ROLLBACK fails', async () => {
    const rollback = unanswered();
    const { client, write } = databaseFailingOn({
      'UPDATE records SET revision = 2': new Error('duplicate key'),
      ROLLBACK: rollback,
    });

    await expect(write()).rejects.toThrow('duplicate key');

    expect(client.release).toHaveBeenCalledWith(rollback);
  });

  it('keeps the connection after an ordinary error', async () => {
    const { client, write, sent } = databaseFailingOn({
      'UPDATE records SET revision = 2': new Error('duplicate key'),
    });

    await expect(write()).rejects.toThrow('duplicate key');

    expect(sent()).toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalledWith(undefined);
  });
});
