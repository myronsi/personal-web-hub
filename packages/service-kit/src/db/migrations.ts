import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertSchemaName, quoteIdent, type Database } from './database.js';

export interface Migration {
  /** Unique, stable id; files use their name without `.sql`, e.g. `0001_notes`. */
  id: string;
  sql: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

const FILE_PATTERN = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** Loads `NNNN_name.sql` files from a directory, ordered by name. */
export async function loadMigrations(directory: string): Promise<Migration[]> {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  const migrations: Migration[] = [];
  for (const file of files) {
    if (!FILE_PATTERN.test(file)) {
      throw new MigrationError(`Migration file "${file}" must be named NNNN_lowercase_name.sql`);
    }
    migrations.push({ id: file.slice(0, -4), sql: await readFile(join(directory, file), 'utf8') });
  }
  return migrations;
}

/** Schemas no service migration may touch. Each service also must not touch other services' schemas. */
const FOREIGN_SCHEMAS = [
  'public',
  'pgboss',
  'auth',
  'ai',
  'records',
  'notifications',
  'password',
  'calendar',
  'storage',
  'statistics',
  'automation',
  'integration',
  'search',
];

function stripCommentsAndLiterals(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * Static check that a migration stays inside its own schema. This is a safety net for
 * mistakes; the real boundary is the database user, which has rights only on its schema.
 */
export function findSchemaViolations(sql: string, schema: string): string[] {
  const code = stripCommentsAndLiterals(sql);
  const problems: string[] = [];
  const rules: [RegExp, string][] = [
    [/\bsearch_path\b/i, 'changes search_path'],
    [/\b(create|alter|drop)\s+schema\b/i, 'creates, alters or drops a schema'],
    [/\bset\s+(local\s+|session\s+)?role\b/i, 'switches role'],
    [/\b(create|drop)\s+extension\b/i, 'manages extensions (done by infrastructure/postgres)'],
    [/\bgrant\b|\brevoke\b/i, 'changes privileges'],
  ];
  for (const [pattern, message] of rules) {
    if (pattern.test(code)) {
      problems.push(message);
    }
  }
  for (const foreign of FOREIGN_SCHEMAS) {
    if (foreign === schema) {
      continue;
    }
    if (new RegExp(`(?<![\\w."])"?${foreign}"?\\s*\\.\\s*"?[A-Za-z_]`, 'i').test(code)) {
      problems.push(`references schema "${foreign}"`);
    }
  }
  return problems;
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
}

export interface RunMigrationsOptions {
  db: Database;
  migrations: readonly Migration[];
  /** Log progress; defaults to silence. */
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

/**
 * Applies pending migrations to the service's own schema, all in one transaction under an
 * advisory lock (safe when several replicas start together). Applied migrations are recorded
 * in `<schema>.schema_migrations` with a checksum; editing an applied file is an error.
 * Statements that cannot run in a transaction (e.g. CREATE INDEX CONCURRENTLY) are not supported.
 */
export async function runMigrations(options: RunMigrationsOptions): Promise<string[]> {
  const { db, migrations } = options;
  const schema = db.schema;
  assertSchemaName(schema);
  const seen = new Set<string>();
  for (const migration of migrations) {
    if (seen.has(migration.id)) {
      throw new MigrationError(`Duplicate migration id ${migration.id}`);
    }
    seen.add(migration.id);
    const problems = findSchemaViolations(migration.sql, schema);
    if (problems.length > 0) {
      throw new MigrationError(`Migration ${migration.id} ${problems.join(', ')}`);
    }
  }

  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `hub:migrations:${schema}`,
    ]);
    const owner = await tx.query<{ owned: boolean }>(
      'SELECT pg_get_userbyid(nspowner) = current_user AS owned FROM pg_namespace WHERE nspname = $1',
      [schema],
    );
    if (owner.rows.length === 0) {
      throw new MigrationError(
        `Schema "${schema}" does not exist; it is created by infrastructure/postgres`,
      );
    }
    if (!owner.rows[0]?.owned) {
      throw new MigrationError(`Schema "${schema}" is not owned by the connecting user`);
    }
    await tx.query(`SET LOCAL search_path TO ${quoteIdent(schema)}, extensions`);
    await tx.query(`CREATE TABLE IF NOT EXISTS ${quoteIdent(schema)}.schema_migrations (
      id text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = new Map(
      (
        await tx.query<{ id: string; checksum: string }>(
          `SELECT id, checksum FROM ${quoteIdent(schema)}.schema_migrations`,
        )
      ).rows.map((row) => [row.id, row.checksum]),
    );

    const newlyApplied: string[] = [];
    for (const migration of migrations) {
      const sum = checksum(migration.sql);
      const previous = applied.get(migration.id);
      if (previous !== undefined) {
        if (previous !== sum) {
          throw new MigrationError(
            `Migration ${migration.id} was changed after it was applied; add a new migration instead`,
          );
        }
        continue;
      }
      options.log?.('applying migration', { id: migration.id, schema });
      await tx.query(migration.sql);
      await tx.query(
        `INSERT INTO ${quoteIdent(schema)}.schema_migrations (id, checksum) VALUES ($1, $2)`,
        [migration.id, sum],
      );
      newlyApplied.push(migration.id);
    }
    return newlyApplied;
  });
}
