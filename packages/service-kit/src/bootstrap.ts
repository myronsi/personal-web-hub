import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ServiceConfig } from './config/config.js';
import { PgDatabase } from './db/database.js';
import { serviceKitMigrations } from './db/kit-migrations.js';
import { loadMigrations, runMigrations, type Migration } from './db/migrations.js';
import { createLogger, PinoNestLogger } from './logging/logger.js';

/** Applies the service-kit migrations and then the service's own, in its schema only. */
export async function migrate(config: ServiceConfig, migrationsDir?: string): Promise<string[]> {
  const logger = createLogger({ service: config.service, level: config.logLevel });
  const db = new PgDatabase({
    connectionString: config.database.url,
    schema: config.database.schema,
    max: 1,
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

/** Applies Express settings every service shares. Call it on test apps too. */
export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  express.disable('x-powered-by');
  // Requests reach services from Traefik or other containers; client IPs are not used for auth.
  express.set('trust proxy', false);
  express.enableShutdownHooks();
}

export interface RunServiceOptions {
  config: ServiceConfig;
  /** Directory with the service's NNNN_name.sql migrations. */
  migrationsDir?: string;
}

/** Container entry point: migrate, create the Nest app with JSON logs, listen. */
/** A module class or `AppModule.register(...)`. */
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
