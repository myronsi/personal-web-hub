import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const COMPOSE_FILE = fileURLToPath(
  new URL('../../../../infrastructure/compose.yaml', import.meta.url),
);

export interface ComposeService {
  read_only?: boolean;
  tmpfs?: string[];
  mem_limit?: string;
  image?: string;
  build?: unknown;
  command?: string[];
  restart?: string;
  depends_on?: Record<string, { condition: string }>;
  environment?: Record<string, string>;
  networks?: string[];
  labels?: Record<string, string>;
}

export function loadComposeServiceNames(): string[] {
  const document = parse(readFileSync(COMPOSE_FILE, 'utf8'), { merge: true }) as {
    services?: Record<string, ComposeService>;
  };
  return Object.keys(document.services ?? {});
}

export function loadComposeService(name: string): ComposeService | undefined {
  const document = parse(readFileSync(COMPOSE_FILE, 'utf8'), { merge: true }) as {
    services?: Record<string, ComposeService>;
  };
  return document.services?.[name];
}

export const STATIC_CONFIG_FILE = fileURLToPath(
  new URL('../../../../infrastructure/traefik/traefik.yml', import.meta.url),
);

export type AliasHeadersStrategy = 'keep' | 'delete' | 'reject';

interface StaticConfig {
  global?: { aliasHeadersStrategy?: AliasHeadersStrategy };
  entryPoints?: Record<string, { http?: { aliasHeadersStrategy?: AliasHeadersStrategy } }>;
}

function loadStaticConfig(): StaticConfig {
  return parse(readFileSync(STATIC_CONFIG_FILE, 'utf8')) as StaticConfig;
}

export function loadEntryPointNames(): string[] {
  return Object.keys(loadStaticConfig().entryPoints ?? {});
}

export function loadAliasHeadersStrategy(entryPoint = 'web'): AliasHeadersStrategy {
  const document = loadStaticConfig();
  return (
    document.entryPoints?.[entryPoint]?.http?.aliasHeadersStrategy ??
    document.global?.aliasHeadersStrategy ??
    'keep'
  );
}

export const MIDDLEWARES_FILE = fileURLToPath(
  new URL('../../../../infrastructure/traefik/dynamic/middlewares.yml', import.meta.url),
);

export interface TraefikMiddleware {
  headers?: {
    customRequestHeaders?: Record<string, string>;
    accessControlAllowOriginList?: string[];
    accessControlAllowHeaders?: string[];
  };
  forwardAuth?: { address: string; authRequestHeaders: string[]; authResponseHeaders: string[] };
  buffering?: { maxRequestBodyBytes: number };
  chain?: { middlewares: string[] };
}

export type TraefikMiddlewares = Record<string, TraefikMiddleware>;

const SPLIT_ENV_TO_JSON =
  /\{\{\s*env\s+"([A-Z0-9_]+)"\s*\|\s*splitList\s+"([^"]*)"\s*\|\s*toJson\s*\}\}/g;

export function renderTraefikTemplate(text: string, env: Record<string, string>): string {
  const rendered = text.replace(SPLIT_ENV_TO_JSON, (_match, name: string, separator: string) =>
    JSON.stringify((env[name] ?? '').split(separator)),
  );
  if (rendered.includes('{{')) {
    throw new Error('middlewares.yml uses a template form this simulation does not know');
  }
  return rendered;
}

export function loadTraefikMiddlewares(env: Record<string, string> = {}): TraefikMiddlewares {
  const document = parse(renderTraefikTemplate(readFileSync(MIDDLEWARES_FILE, 'utf8'), env)) as {
    http: { middlewares: TraefikMiddlewares };
  };
  return document.http.middlewares;
}

export function expandChain(middlewares: TraefikMiddlewares, name: string): string[] {
  const middleware = middlewares[name];
  if (!middleware) {
    throw new Error(`Unknown middleware ${name}`);
  }
  return middleware.chain
    ? middleware.chain.middlewares.flatMap((child) => expandChain(middlewares, child))
    : [name];
}

export type ForwardAuthServer = (
  forwardedToAuth: Record<string, string>,
) => Promise<Record<string, string> | undefined>;

function lowerCaseKeys(headers: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
}

export async function forwardThroughChain(
  middlewares: TraefikMiddlewares,
  chain: string,
  clientHeaders: Record<string, string>,
  authServer: ForwardAuthServer,
  aliasHeadersStrategy: AliasHeadersStrategy = loadAliasHeadersStrategy(),
): Promise<Record<string, string> | undefined> {
  const headers = lowerCaseKeys(clientHeaders);
  const aliases = [...headers.keys()].filter((key) => /[^a-z0-9-]/.test(key));
  if (aliases.length > 0 && aliasHeadersStrategy === 'reject') {
    return undefined;
  }
  if (aliasHeadersStrategy === 'delete') {
    for (const key of aliases) {
      headers.delete(key);
    }
  }
  for (const name of expandChain(middlewares, chain)) {
    const middleware = middlewares[name]!;
    for (const [key, value] of Object.entries(middleware.headers?.customRequestHeaders ?? {})) {
      if (value === '') {
        headers.delete(key.toLowerCase());
      } else {
        headers.set(key.toLowerCase(), value);
      }
    }
    if (middleware.forwardAuth) {
      const toAuth = Object.fromEntries(
        middleware.forwardAuth.authRequestHeaders
          .map((key) => [key, headers.get(key.toLowerCase())] as const)
          .filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
      );
      const authResponse = await authServer(toAuth);
      if (!authResponse) {
        return undefined;
      }
      const fromAuth = lowerCaseKeys(authResponse);
      for (const key of middleware.forwardAuth.authResponseHeaders) {
        const value = fromAuth.get(key.toLowerCase());
        if (value !== undefined) {
          headers.set(key.toLowerCase(), value);
        }
      }
    }
  }
  return Object.fromEntries(headers);
}
