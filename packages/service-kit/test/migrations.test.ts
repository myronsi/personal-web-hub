import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findSchemaViolations,
  loadMigrations,
  MigrationError,
  runMigrations,
  serviceKitMigrations,
} from '../src/index.js';
import { PgliteDatabase } from '../src/testing/pglite.js';

describe('findSchemaViolations', () => {
  it('refuses statements that would leave the migration transaction', () => {
    for (const statement of [
      'COMMIT',
      'commit work',
      'ROLLBACK',
      'BEGIN',
      'END',
      'ABORT',
      'START TRANSACTION',
      "prepare transaction 'x'",
    ]) {
      expect(findSchemaViolations(`CREATE TABLE t (x int); ${statement};`, 'records')).toContain(
        'controls the transaction',
      );
    }
    const body = 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN; RETURN 1; END $$;';
    const caseExpression = 'SELECT CASE WHEN true THEN 1 END;';
    expect(findSchemaViolations(`${body}\n${caseExpression}`, 'records')).toEqual([]);
  });

  it('accepts plain DDL in the own schema', () => {
    expect(
      findSchemaViolations(
        'CREATE TABLE notes (id uuid); ALTER TABLE records.notes ADD x int;',
        'records',
      ),
    ).toEqual([]);
  });

  it('ignores names inside comments and strings', () => {
    expect(
      findSchemaViolations("-- auth.credentials\nINSERT INTO t VALUES ('public.x');", 'records'),
    ).toEqual([]);
  });

  it.each([
    ['SELECT * FROM auth.credentials', 'references schema "auth"'],
    ['CREATE TABLE public.leak (x int)', 'references schema "public"'],
    ['INSERT INTO "pgboss"."job" VALUES (1)', 'references schema "pgboss"'],
    ['SET search_path TO auth', 'changes search_path'],
    ['CREATE SCHEMA other', 'creates, alters or drops a schema'],
    ['SET ROLE svc_auth', 'switches role'],
    ['CREATE EXTENSION vector', 'manages extensions (done by infrastructure/postgres)'],
    ['GRANT ALL ON notes TO PUBLIC', 'changes privileges'],
  ])('rejects %j', (sql, message) => {
    expect(findSchemaViolations(sql, 'records')).toContain(message);
  });
});

describe('runMigrations on PGlite', () => {
  it('applies service-kit and own migrations once, then nothing', async () => {
    const db = await PgliteDatabase.create('records');
    const own = [
      { id: '0001_notes', sql: 'CREATE TABLE notes (id uuid PRIMARY KEY, title text NOT NULL);' },
    ];
    const applied = await runMigrations({ db, migrations: [...serviceKitMigrations, ...own] });
    expect(applied).toEqual([
      'service-kit/0001_outbox',
      'service-kit/0002_processed_events',
      '0001_notes',
    ]);
    expect(await runMigrations({ db, migrations: [...serviceKitMigrations, ...own] })).toEqual([]);

    const tables = await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'records' ORDER BY table_name",
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'notes',
      'outbox',
      'processed_events',
      'schema_migrations',
    ]);
    await db.close();
  });

  it('refuses a migration that was edited after it was applied', async () => {
    const db = await PgliteDatabase.create('records');
    await runMigrations({ db, migrations: [{ id: '0001_a', sql: 'CREATE TABLE a (x int);' }] });
    await expect(
      runMigrations({ db, migrations: [{ id: '0001_a', sql: 'CREATE TABLE a (x bigint);' }] }),
    ).rejects.toThrow(/changed after it was applied/);
    await db.close();
  });

  it('rolls back everything when one migration fails', async () => {
    const db = await PgliteDatabase.create('records');
    await expect(
      runMigrations({
        db,
        migrations: [
          { id: '0001_ok', sql: 'CREATE TABLE ok (x int);' },
          { id: '0002_broken', sql: 'CREATE TABLE broken (x nosuchtype);' },
        ],
      }),
    ).rejects.toThrow();
    const { rows } = await db.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'records' AND table_name = 'ok'",
    );
    expect(rows).toHaveLength(0);
    await db.close();
  });

  it('refuses foreign-schema SQL before touching the database and a missing schema', async () => {
    const db = await PgliteDatabase.create('records');
    await expect(
      runMigrations({ db, migrations: [{ id: '0001_x', sql: 'DROP TABLE auth.credentials;' }] }),
    ).rejects.toThrow(MigrationError);
    await db.pg.exec('DROP SCHEMA records CASCADE');
    await expect(runMigrations({ db, migrations: [] })).rejects.toThrow(/does not exist/);
    await db.close();
  });

  it('loads NNNN_name.sql files in order and rejects other names', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'hub-migrations-'));
    await writeFile(join(directory, '0002_second.sql'), 'SELECT 2;');
    await writeFile(join(directory, '0001_first.sql'), 'SELECT 1;');
    await writeFile(join(directory, 'README.md'), 'ignored');
    expect((await loadMigrations(directory)).map((m) => m.id)).toEqual([
      '0001_first',
      '0002_second',
    ]);
    await writeFile(join(directory, 'Bad-Name.sql'), 'SELECT 3;');
    await expect(loadMigrations(directory)).rejects.toThrow(MigrationError);
  });
});
