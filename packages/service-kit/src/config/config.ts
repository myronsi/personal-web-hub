import { SERVICE_NAME_PATTERN, SERVICE_PORT } from '@hub/contracts';
import { z } from 'zod';

const jsonString = <T extends z.ZodType>(schema: T) =>
  z.string().transform((value, ctx) => {
    try {
      return schema.parse(JSON.parse(value));
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Must be valid JSON of the expected shape' });
      return z.NEVER;
    }
  });

export const JwkSchema = z.looseObject({
  kty: z.string(),
  crv: z.string().optional(),
  x: z.string(),
});

export const SCHEMA_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

export const SERVICE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export const serviceEnvSchema = z.object({
  SERVICE_NAME: z.string().regex(SERVICE_NAME_PATTERN),
  SERVICE_VERSION: z.string().regex(SERVICE_VERSION_PATTERN).default('dev'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(SERVICE_PORT),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_SCHEMA: z.string().regex(SCHEMA_NAME_PATTERN).optional(),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).optional(),
  DATABASE_QUERY_TIMEOUT_MS: z.coerce.number().int().min(100).max(600_000).optional(),
  BUS_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BUS_SCHEMA: z.string().regex(SCHEMA_NAME_PATTERN).default('pgboss'),
  SERVICE_JWT_PRIVATE_JWK: jsonString(JwkSchema.extend({ d: z.string() })),
  HUB_TRUSTED_JWKS: jsonString(z.record(z.string().regex(SERVICE_NAME_PATTERN), JwkSchema)),
});

export type ServiceEnv = z.output<typeof serviceEnvSchema>;

export interface ServiceConfig {
  service: string;
  version: string;
  nodeEnv: ServiceEnv['NODE_ENV'];
  host: string;
  port: number;
  logLevel: ServiceEnv['LOG_LEVEL'];
  database: {
    url: string;
    schema: string;
    connectTimeoutMs?: number | undefined;
    queryTimeoutMs?: number | undefined;
  };
  bus: { url: string; schema: string };
  keys: {
    privateJwk: z.infer<typeof JwkSchema> & { d: string };
    trusted: Record<string, z.infer<typeof JwkSchema>>;
  };
}

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid service configuration:\n  ${issues.join('\n  ')}`);
    this.name = 'ConfigError';
  }
}

export function loadServiceConfig(
  env: Record<string, string | undefined> = process.env,
): ServiceConfig {
  const parsed = serviceEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  const value = parsed.data;
  const schema = value.DATABASE_SCHEMA ?? value.SERVICE_NAME;
  if (!SCHEMA_NAME_PATTERN.test(schema)) {
    throw new ConfigError([`DATABASE_SCHEMA: "${schema}" is not a plain schema identifier`]);
  }
  if (!('auth' in value.HUB_TRUSTED_JWKS)) {
    throw new ConfigError(['HUB_TRUSTED_JWKS: must contain the public key of "auth"']);
  }
  return {
    service: value.SERVICE_NAME,
    version: value.SERVICE_VERSION,
    nodeEnv: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    logLevel: value.LOG_LEVEL,
    database: {
      url: value.DATABASE_URL,
      schema,
      connectTimeoutMs: value.DATABASE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: value.DATABASE_QUERY_TIMEOUT_MS,
    },
    bus: { url: value.BUS_DATABASE_URL, schema: value.BUS_SCHEMA },
    keys: { privateJwk: value.SERVICE_JWT_PRIVATE_JWK, trusted: value.HUB_TRUSTED_JWKS },
  };
}
