import { HealthReportSchema, healthHttpStatus, PATHS, type HealthReport } from '@hub/contracts';
import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators.js';
import type { EventBus } from '../bus/event-bus.js';
import type { ServiceConfig } from '../config/config.js';
import type { Database } from '../db/database.js';
import type { Logger } from '../logging/logger.js';
import { HEALTH_CHECKS, LOGGER, SERVICE_CONFIG } from '../nest/tokens.js';
import type { OutboxStore } from '../outbox/outbox-store.js';

export type { HealthReport };

export interface HealthCheckResult {
  status?: 'ok' | 'degraded';
  outbox?: NonNullable<HealthReport['outbox']>;
  queue?: NonNullable<HealthReport['queue']>;
}

export interface HealthCheck {
  name: string;
  critical?: boolean;
  check(): Promise<HealthCheckResult | undefined>;
}

export interface HealthThresholds {
  outboxDegradedAfterSeconds?: number;
  queueDegradedAfterSeconds?: number;
}

export const DEFAULT_OUTBOX_DEGRADED_AFTER_SECONDS = 300;
export const DEFAULT_QUEUE_DEGRADED_AFTER_SECONDS = 600;

function staleness(ageSeconds: number | null, limitSeconds: number): 'ok' | 'degraded' {
  return ageSeconds !== null && ageSeconds > limitSeconds ? 'degraded' : 'ok';
}

export function databaseHealthCheck(db: Database): HealthCheck {
  return {
    name: 'database',
    critical: true,
    check: async () => {
      await db.query('SELECT 1');
      return undefined;
    },
  };
}

export function outboxHealthCheck(
  store: Pick<OutboxStore, 'pendingSnapshot'>,
  degradedAfterSeconds = DEFAULT_OUTBOX_DEGRADED_AFTER_SECONDS,
): HealthCheck {
  return {
    name: 'outbox',
    critical: false,
    check: async () => {
      const outbox = await store.pendingSnapshot();
      return {
        status: staleness(outbox.oldestPendingAgeSeconds, degradedAfterSeconds),
        outbox,
      };
    },
  };
}

export function queueHealthCheck(
  bus: Pick<EventBus, 'queueSnapshot'>,
  degradedAfterSeconds = DEFAULT_QUEUE_DEGRADED_AFTER_SECONDS,
): HealthCheck {
  return {
    name: 'queue',
    critical: false,
    check: async () => {
      const queue = await bus.queueSnapshot();
      return { status: staleness(queue.oldestQueuedAgeSeconds, degradedAfterSeconds), queue };
    },
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`timed out after ${ms} ms`), { code: 'ETIMEDOUT' }));
    }, ms);
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer);
    });
  });
}

export interface RunHealthChecksOptions {
  service: string;
  version: string;
  logger?: Logger;
  timeoutMs?: number;
  now?: () => Date;
  state?: HealthState;
}

export interface HealthState {
  failing: boolean;
}

function reportTransition(
  failed: readonly { check: HealthCheck; error: unknown }[],
  state: HealthState,
  logger: Logger | undefined,
): void {
  if (failed.length > 0 === state.failing) {
    return;
  }
  state.failing = failed.length > 0;
  if (state.failing) {
    const checks = failed.map(({ check }) => check.name);
    logger?.warn({ checks, err: failed[0]?.error }, 'health check failed');
  } else {
    logger?.info('health checks recovered');
  }
}

export async function runHealthChecks(
  checks: readonly HealthCheck[],
  options: RunHealthChecksOptions,
): Promise<HealthReport> {
  const outcomes = await Promise.all(
    checks.map(async (check) => {
      try {
        const result = await withTimeout(check.check(), options.timeoutMs ?? 2000);
        return { check, status: result?.status ?? ('ok' as const), result, error: undefined };
      } catch (error) {
        return { check, status: 'fail' as const, result: undefined, error };
      }
    }),
  );
  reportTransition(
    outcomes.filter(({ status }) => status === 'fail'),
    options.state ?? { failing: false },
    options.logger,
  );
  const criticalFailed = outcomes.some(
    ({ check, status }) => status === 'fail' && check.critical !== false,
  );
  const anyNotOk = outcomes.some(({ status }) => status !== 'ok');
  const report: HealthReport = {
    status: criticalFailed ? 'fail' : anyNotOk ? 'degraded' : 'ok',
    service: options.service,
    version: options.version,
    checkedAt: (options.now?.() ?? new Date()).toISOString(),
    checks: Object.fromEntries(outcomes.map(({ check, status }) => [check.name, status])),
  };
  for (const { result } of outcomes) {
    if (result?.outbox) {
      report.outbox = result.outbox;
    }
    if (result?.queue) {
      report.queue = result.queue;
    }
  }
  return HealthReportSchema.parse(report);
}

@Controller()
export class HealthController {
  private readonly state: HealthState = { failing: false };

  constructor(
    @Inject(HEALTH_CHECKS) private readonly checks: HealthCheck[],
    @Inject(SERVICE_CONFIG) private readonly config: ServiceConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  @Public()
  @Get(PATHS.healthz)
  async health(@Res({ passthrough: true }) response: Response): Promise<HealthReport> {
    const report = await runHealthChecks(this.checks, {
      service: this.config.service,
      version: this.config.version,
      logger: this.logger,
      state: this.state,
    });
    response.status(healthHttpStatus(report.status)).setHeader('cache-control', 'no-store');
    return report;
  }
}
