import { PATHS } from '@hub/contracts';
import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators.js';
import type { Database } from '../db/database.js';
import type { Logger } from '../logging/logger.js';
import { HEALTH_CHECKS, LOGGER } from '../nest/tokens.js';

export interface HealthCheck {
  /** Short name shown in the response, e.g. `database`. */
  name: string;
  /** Resolves when healthy; throws (or times out) otherwise. */
  check(): Promise<void>;
}

export interface HealthReport {
  status: 'ok' | 'fail';
  checks: Record<string, 'ok' | 'fail'>;
}

export function databaseHealthCheck(db: Database): HealthCheck {
  return {
    name: 'database',
    check: async () => {
      await db.query('SELECT 1');
    },
  };
}

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer);
    });
  });
}

export async function runHealthChecks(
  checks: readonly HealthCheck[],
  logger?: Logger,
  timeoutMs = 2000,
): Promise<HealthReport> {
  const results = await Promise.all(
    checks.map(async (check) => {
      try {
        await withTimeout(check.check(), timeoutMs);
        return [check.name, 'ok'] as const;
      } catch (error) {
        logger?.warn(
          { check: check.name, err: error instanceof Error ? error.message : String(error) },
          'health check failed',
        );
        return [check.name, 'fail'] as const;
      }
    }),
  );
  const report: HealthReport = { status: 'ok', checks: Object.fromEntries(results) };
  if (results.some(([, status]) => status === 'fail')) {
    report.status = 'fail';
  }
  return report;
}

/**
 * `GET /healthz`: 200 `{status:"ok"}` or 503 `{status:"fail"}`, with per-check results and
 * no error details (the heartbeat logs are public). Not routed through Traefik.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject(HEALTH_CHECKS) private readonly checks: HealthCheck[],
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Public()
  @Get(PATHS.healthz)
  async health(@Res({ passthrough: true }) response: Response): Promise<HealthReport> {
    const report = await runHealthChecks(this.checks, this.logger);
    response.status(report.status === 'ok' ? 200 : 503).setHeader('cache-control', 'no-store');
    return report;
  }
}
