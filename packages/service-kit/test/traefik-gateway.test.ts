import { describe, expect, it } from 'vitest';
import {
  expandChain,
  forwardThroughChain,
  loadAliasHeadersStrategy,
  loadComposeService,
  loadEntryPointNames,
  loadTraefikMiddlewares,
  renderTraefikTemplate,
} from './support/traefik-gateway.js';

const TAURI_ORIGINS = 'tauri://localhost,http://tauri.localhost';
const middlewares = loadTraefikMiddlewares({ HUB_CORS_ORIGINS: TAURI_ORIGINS });
const verifiedIdentity = () =>
  Promise.resolve({
    'X-Hub-User-Id': 'user-1',
    'X-Hub-Device-Id': 'device-1',
    'X-Hub-Identity': 'signed.identity.assertion',
  });
const clientRequest = {
  Authorization: 'Bearer client.access.token',
  Cookie: 'hub_refresh=synthetic',
  'X-Hub-User-Id': 'someone-else',
  'X-Request-Id': 'req-1',
};

describe('Traefik chains in middlewares.yml', () => {
  it('hands the client token to auth and never to the service on protected routes', async () => {
    for (const chain of ['hub-secure', 'hub-secure-stream']) {
      const seenByAuth: Record<string, string>[] = [];
      const forwarded = await forwardThroughChain(middlewares, chain, clientRequest, (headers) => {
        seenByAuth.push(headers);
        return verifiedIdentity();
      });
      expect(seenByAuth[0]).toMatchObject({
        Authorization: 'Bearer client.access.token',
        Cookie: 'hub_refresh=synthetic',
      });
      expect(forwarded).toEqual({
        'x-request-id': 'req-1',
        'x-hub-user-id': 'user-1',
        'x-hub-device-id': 'device-1',
        'x-hub-identity': 'signed.identity.assertion',
      });
    }
  });

  it('stops the request when auth refuses it', async () => {
    const forwarded = await forwardThroughChain(middlewares, 'hub-secure', clientRequest, () =>
      Promise.resolve(undefined),
    );
    expect(forwarded).toBeUndefined();
  });

  it('keeps the cookie on public routes but never client identity headers', async () => {
    const forwarded = await forwardThroughChain(middlewares, 'hub-public', clientRequest, () =>
      Promise.reject(new Error('public routes do not call ForwardAuth')),
    );
    expect(forwarded).toMatchObject({ cookie: 'hub_refresh=synthetic' });
    expect(forwarded).not.toHaveProperty('x-hub-user-id');
  });

  it('answers CORS in every chain with the configured origins only', () => {
    for (const chain of ['hub-secure', 'hub-secure-stream', 'hub-public']) {
      expect(expandChain(middlewares, chain)).toContain('hub-cors');
    }
    const cors = middlewares['hub-cors']!.headers!;
    expect(cors.accessControlAllowOriginList).toEqual([
      'tauri://localhost',
      'http://tauri.localhost',
    ]);
    expect(cors.accessControlAllowOriginList).not.toContain('*');
    expect(cors.accessControlAllowHeaders).toContain('Authorization');
    expect(cors.accessControlAllowHeaders).not.toContain('Idempotency-Key');
  });

  it('answers CORS before ForwardAuth, so preflight requests need no token', () => {
    for (const chain of ['hub-secure', 'hub-secure-stream']) {
      const order = expandChain(middlewares, chain);
      expect(order.indexOf('hub-cors')).toBeLessThan(order.indexOf('hub-forward-auth'));
      expect(order.at(-1)).toBe('hub-strip-credentials');
    }
  });

  it('limits request bodies only after ForwardAuth on secure routes, never on streams', () => {
    const secure = expandChain(middlewares, 'hub-secure');
    expect(secure.slice(-3)).toEqual([
      'hub-forward-auth',
      'hub-body-limit',
      'hub-strip-credentials',
    ]);
    expect(expandChain(middlewares, 'hub-public')).toContain('hub-body-limit');
    expect(expandChain(middlewares, 'hub-secure-stream')).not.toContain('hub-body-limit');
  });

  it('drops header aliases at every entry point', () => {
    const entryPoints = loadEntryPointNames();
    expect(entryPoints).toContain('web');
    for (const entryPoint of entryPoints) {
      expect(loadAliasHeadersStrategy(entryPoint), entryPoint).toBe('delete');
    }
  });

  it('removes every header name outside letters, digits and hyphens', async () => {
    const aliased = {
      X_Hub_User_Id: 'someone-else',
      'X.Hub.User.Id': 'someone-else',
      X_Hub_Identity: 'forged',
    };
    for (const chain of ['hub-secure', 'hub-secure-stream', 'hub-public']) {
      const forwarded = await forwardThroughChain(middlewares, chain, aliased, verifiedIdentity);
      expect(Object.keys(forwarded ?? {}).filter((key) => /[^a-z0-9-]/.test(key))).toEqual([]);
    }
    const kept = await forwardThroughChain(
      middlewares,
      'hub-public',
      aliased,
      verifiedIdentity,
      'keep',
    );
    expect(kept).toHaveProperty('x_hub_user_id', 'someone-else');
  });

  it('gives the read-only Traefik container a writable /tmp for bodies over 1 MiB', () => {
    const traefik = loadComposeService('traefik');
    expect(traefik?.read_only).toBe(true);
    expect(traefik?.tmpfs).toContain('/tmp:size=64m');
  });

  it('renders an empty origin list without a wildcard', () => {
    const rendered = renderTraefikTemplate(
      'list: {{ env "HUB_CORS_ORIGINS" | splitList "," | toJson }}',
      {},
    );
    expect(rendered).toBe('list: [""]');
  });
});
