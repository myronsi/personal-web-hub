import { z } from 'zod';

/** Services of the first version (ADR 017). */
export const V1_SERVICES = ['auth', 'ai', 'records', 'notifications'] as const;

/** Services planned for later phases (see "Границы сервисов"). */
export const PLANNED_SERVICES = [
  'password',
  'calendar',
  'storage',
  'statistics',
  'automation',
  'integration',
  'search',
] as const;

export type V1ServiceName = (typeof V1_SERVICES)[number];
export type ServiceName = V1ServiceName | (typeof PLANNED_SERVICES)[number];

/**
 * A service name: lowercase letters and digits, optionally separated by single hyphens.
 * It doubles as the Postgres schema name, so it must stay a plain identifier.
 */
export const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const ServiceNameSchema = z
  .string()
  .regex(SERVICE_NAME_PATTERN, 'Service name must be lowercase, e.g. "records"')
  .max(32)
  .meta({ description: 'Name of a Hub service', example: 'records' });

export function isKnownService(value: string): value is ServiceName {
  return (
    (V1_SERVICES as readonly string[]).includes(value) ||
    (PLANNED_SERVICES as readonly string[]).includes(value)
  );
}
