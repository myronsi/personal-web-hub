import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { MigrationConfig, ServiceConfig } from './config/config.js';
import { PgDatabase } from './db/database.js';
import { serviceKitMigrations } from './db/kit-migrations.js';
import { loadMigrations, runMigrations, type Migration } from './db/migrations.js';
import { createLogger, PinoNestLogger } from './logging/logger.js';

export async function migrate(config: MigrationConfig, migrationsDir?: string): Promise<string[]> {
  const logger = createLogger({ service: config.service, level: config.logLevel });
  const db = new PgDatabase({
    connectionString: config.database.url,
    schema: config.database.schema,
    logger,
    max: 1,
    connectTimeoutMs: config.database.connectTimeoutMs,
    queryTimeoutMs: 0,
  });
  try {
    const own: Migration[] = migrationsDir ? await loadMigrations(migrationsDir) : [];
    const applied = await runMigrations({
      db,
      migrations: [...serviceKitMigrations, ...own],
      log: (message, fields) => {
        logger.info(fields ?? {}, message);
      },
    });
    logger.info({ applied: applied.length }, 'migrations done');
    return applied;
  } finally {
    await db.close();
  }
}

export const JSON_BODY_LIMIT_BYTES = 256 * 1024;

export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  express.useBodyParser('json', { limit: JSON_BODY_LIMIT_BYTES });
  express.disable('x-powered-by');
  express.set('trust proxy', false);
  express.enableShutdownHooks();
}

export interface RunServiceOptions {
  config: ServiceConfig;
  migrationsDir?: string;
}

export type RootModule = Parameters<typeof NestFactory.create>[0];

export async function runService(
  rootModule: RootModule,
  options: RunServiceOptions,
): Promise<INestApplication> {
  await migrate(options.config, options.migrationsDir);
  const app = await NestFactory.create<NestExpressApplication>(rootModule, { bufferLogs: true });
  app.useLogger(app.get(PinoNestLogger));
  configureApp(app);
  await app.listen(options.config.port, options.config.host);
  return app;
}
