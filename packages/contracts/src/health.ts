import { z } from 'zod';
import { ServiceNameSchema } from './services.js';

export const HEALTH_STATUSES = ['ok', 'degraded', 'fail'] as const;

export const HealthStatusSchema = z.enum(HEALTH_STATUSES);

const count = z.number().int().nonnegative();
const ageSeconds = count.nullable();

export const HealthReportSchema = z
  .object({
    status: HealthStatusSchema,
    service: ServiceNameSchema,
    version: z.string().min(1).max(64),
    checkedAt: z.iso.datetime({ offset: true }),
    checks: z.record(z.string().min(1).max(64), HealthStatusSchema),
    outbox: z.object({ pending: count, oldestPendingAgeSeconds: ageSeconds }).optional(),
    queue: z.object({ queued: count, oldestQueuedAgeSeconds: ageSeconds }).optional(),
  })
  .meta({ id: 'HealthReport' });

export type HealthStatus = z.infer<typeof HealthStatusSchema>;
export type HealthReport = z.infer<typeof HealthReportSchema>;

export function healthHttpStatus(status: HealthStatus): 200 | 503 {
  return status === 'fail' ? 503 : 200;
}
