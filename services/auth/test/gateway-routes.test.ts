import { describe, expect, it } from 'vitest';
import {
  expandChain,
  loadComposeService,
  loadComposeServiceNames,
  loadTraefikMiddlewares,
  type ComposeService,
} from '../../../packages/service-kit/test/support/traefik-gateway.js';

const SIGN_IN_PATHS = [
  '/v1/auth/totp/enrol',
  '/v1/auth/totp/confirm',
  '/v1/auth/login',
  '/v1/auth/refresh',
];

interface Router {
  service: string;
  name: string;
  rule: string;
  labels: Record<string, string>;
}

function service(name: string): ComposeService {
  const found = loadComposeService(name);
  if (!found) {
    throw new Error(`compose.yaml has no service ${name}`);
  }
  return found;
}

function routers(): Router[] {
  return loadComposeServiceNames().flatMap((serviceName) => {
    const labels = loadComposeService(serviceName)?.labels ?? {};
    return Object.entries(labels).flatMap(([key, rule]) => {
      const name = /^traefik\.http\.routers\.([^.]+)\.rule$/.exec(key)?.[1];
      return name === undefined ? [] : [{ service: serviceName, name, rule, labels }];
    });
  });
}

function matches(rule: string, path: string): boolean {
  return rule.split('||').some((term) => {
    const parsed = /^\s*(Path|PathPrefix)\(`([^`]+)`\)\s*$/.exec(term);
    if (!parsed) {
      throw new Error(`rule term this test cannot read: ${term}`);
    }
    return parsed[1] === 'Path' ? path === parsed[2] : path.startsWith(parsed[2]!);
  });
}

const routersFor = (path: string) => routers().filter((router) => matches(router.rule, path));

describe('auth in compose.yaml', () => {
  it('routes each sign-in path to auth through the public chain', () => {
    for (const path of SIGN_IN_PATHS) {
      const found = routersFor(path);
      expect(
        found.map((router) => `${router.service}/${router.name}`),
        path,
      ).toEqual(['auth/auth-public']);
      const { labels } = found[0]!;
      expect(labels['traefik.http.routers.auth-public.middlewares']).toBe('hub-public@file');
      expect(labels['traefik.http.routers.auth-public.entrypoints']).toBe('web');
      expect(labels['traefik.http.routers.auth-public.service']).toBe('auth');
      expect(labels['traefik.http.services.auth.loadbalancer.server.port']).toBe('3000');
    }
  });

  it('limits sign-in attempts in the public chain', () => {
    const chain = expandChain(loadTraefikMiddlewares(), 'hub-public');
    expect(chain).toContain('hub-auth-rate-limit');
  });

  it('never routes verify or any other auth path from outside', () => {
    for (const path of [
      '/v1/auth/verify',
      '/v1/auth/totp',
      '/v1/auth/totp/enrol/',
      '/v1/auth/loginx',
      '/v1/auth/',
      '/v1/auth',
    ]) {
      expect(routersFor(path), path).toEqual([]);
    }
  });

  it('starts auth only after its migration step has finished', () => {
    const auth = service('auth');
    const step = service('auth-migrate');
    expect(auth.depends_on).toEqual({
      postgres: { condition: 'service_healthy' },
      'auth-migrate': { condition: 'service_completed_successfully' },
    });
    expect(step.restart).toBe('no');
    expect(step.image).toBe(auth.image);
    expect(step.build).toBeUndefined();
    expect(auth.build).toBeDefined();
    expect(step.command).toEqual(['node', 'dist/migrate.js']);
    expect(step.networks).toEqual(['backend']);
    expect(step.labels).toBeUndefined();
    expect(auth.networks).toEqual(['edge', 'backend']);
  });

  it('gives the owner connection to the migration step only', () => {
    const auth = service('auth');
    const step = service('auth-migrate');
    expect(step.environment?.['DATABASE_URL']).toBe('${AUTH_OWNER_DATABASE_URL:-}');
    expect(auth.environment?.['DATABASE_URL']).toBe('${AUTH_DATABASE_URL:-}');
    expect(auth.environment?.['SERVICE_JWT_PRIVATE_JWK']).toBe('${AUTH_JWT_PRIVATE_JWK:-}');
    expect(auth.environment?.['AUTH_TOTP_KEY']).toBe('${AUTH_TOTP_KEY:-}');
    for (const name of loadComposeServiceNames().filter((other) => other !== 'auth-migrate')) {
      const values = Object.values(service(name).environment ?? {}).join(' ');
      expect(values, name).not.toContain('AUTH_OWNER_DATABASE_URL');
    }
    const postgres = service('postgres').environment ?? {};
    expect(postgres['HUB_OWNER_SERVICES']?.split(' ')).toContain('auth');
    expect(postgres['AUTH_OWNER_DB_PASSWORD']).toBe('${AUTH_OWNER_DB_PASSWORD:-}');
  });
});
