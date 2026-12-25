import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  generateServiceKeyPair,
  loadMigrationConfig,
  loadServiceConfig,
} from '../src/index.js';

async function env(overrides: Record<string, string | undefined> = {}) {
  const own = await generateServiceKeyPair();
  const auth = await generateServiceKeyPair();
  return {
    SERVICE_NAME: 'records',
    DATABASE_URL: 'postgres://svc_records:synthetic@postgres:5432/hub',
    BUS_DATABASE_URL: 'postgres://hub_bus:synthetic@postgres:5432/hub',
    SERVICE_JWT_PRIVATE_JWK: JSON.stringify(own.privateJwk),
    HUB_TRUSTED_JWKS: JSON.stringify({ auth: auth.publicJwk, records: own.publicJwk }),
    ...overrides,
  };
}

describe('loadMigrationConfig', () => {
  const url = 'postgres://own_records:synthetic@postgres:5432/hub';

  it('needs only the service name and the owner connection', () => {
    expect(loadMigrationConfig({ SERVICE_NAME: 'records', DATABASE_URL: url })).toEqual({
      service: 'records',
      logLevel: 'info',
      database: { url, schema: 'records' },
    });
  });

  it('refuses to run without a connection', () => {
    expect(() => loadMigrationConfig({ SERVICE_NAME: 'records' })).toThrow(ConfigError);
  });
});

describe('loadServiceConfig', () => {
  it('reads a valid environment with defaults', async () => {
    const config = loadServiceConfig(await env());
    expect(config).toMatchObject({
      service: 'records',
      port: 3000,
      host: '0.0.0.0',
      logLevel: 'info',
      database: { schema: 'records' },
      bus: { schema: 'pgboss' },
    });
  });

  it('reads the database connection timeout', async () => {
    const config = loadServiceConfig(await env({ DATABASE_CONNECT_TIMEOUT_MS: '1500' }));
    expect(config.database.connectTimeoutMs).toBe(1500);
  });

  it('reads the database query limit', async () => {
    const config = loadServiceConfig(await env({ DATABASE_QUERY_TIMEOUT_MS: '1500' }));
    expect(config.database.queryTimeoutMs).toBe(1500);
  });

  it('names invalid variables without printing their values', async () => {
    const secretish = 'postgres-url-that-must-not-appear';
    try {
      loadServiceConfig(
        await env({ DATABASE_URL: secretish, SERVICE_JWT_PRIVATE_JWK: '{"no":"jwk"}' }),
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const message = (error as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('SERVICE_JWT_PRIVATE_JWK');
      expect(message).not.toContain(secretish);
    }
  });

  it('requires the auth public key among trusted keys', async () => {
    const own = await generateServiceKeyPair();
    expect(() => loadServiceConfig(envWithoutAuth(own))).toThrow(/auth/);
  });
});

function envWithoutAuth(own: Awaited<ReturnType<typeof generateServiceKeyPair>>) {
  return {
    SERVICE_NAME: 'ai',
    DATABASE_URL: 'postgres://u:p@h/db',
    BUS_DATABASE_URL: 'postgres://u:p@h/db',
    SERVICE_JWT_PRIVATE_JWK: JSON.stringify(own.privateJwk),
    HUB_TRUSTED_JWKS: JSON.stringify({ ai: own.publicJwk }),
  };
}
