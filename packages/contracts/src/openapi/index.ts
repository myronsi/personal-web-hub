import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  type RouteConfig,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { API_VERSION, PATHS } from '../api.js';
import { EVENT_DEFINITIONS } from '../events/registry.js';
import { PROBLEM_CONTENT_TYPE, ProblemDetailsSchema, HTTP_STATUS_TITLES } from '../problem.js';

extendZodWithOpenApi(z);

export { OpenAPIRegistry, type RouteConfig };

export type OpenApiDocument = ReturnType<OpenApiGeneratorV31['generateDocument']>;

export const SECURITY_SCHEMES = {
  gateway: 'gatewayIdentity',
  service: 'serviceToken',
} as const;

export function createApiRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', SECURITY_SCHEMES.gateway, {
    type: 'apiKey',
    in: 'header',
    name: 'X-Hub-Identity',
    description:
      'Set by Traefik ForwardAuth from auth /v1/auth/verify; clients send their device token to Traefik instead.',
  });
  registry.registerComponent('securitySchemes', SECURITY_SCHEMES.service, {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Service JWT (EdDSA) for internal calls over the Docker network.',
  });
  return registry;
}

export function problemResponses(...statuses: number[]): NonNullable<RouteConfig['responses']> {
  const responses: NonNullable<RouteConfig['responses']> = {};
  for (const status of statuses) {
    responses[status] = {
      description: HTTP_STATUS_TITLES[status] ?? 'Error',
      content: { [PROBLEM_CONTENT_TYPE]: { schema: ProblemDetailsSchema } },
    };
  }
  return responses;
}

export interface OpenApiDocumentInfo {
  service: string;
  title?: string;
  description?: string;
  version: string;
}

const VERSIONED_PATH = new RegExp(`^/${API_VERSION}/`);

export function generateOpenApiDocument(
  registry: OpenAPIRegistry,
  info: OpenApiDocumentInfo,
): OpenApiDocument {
  for (const definition of registry.definitions) {
    if (definition.type === 'route') {
      const { path } = definition.route;
      if (!VERSIONED_PATH.test(path) && path !== PATHS.healthz) {
        throw new Error(`Route ${path} must start with /${API_VERSION}/`);
      }
    }
  }
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: info.title ?? `Personal Web Hub — ${info.service}`,
      version: info.version,
      ...(info.description ? { description: info.description } : {}),
      license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' },
    },
  });
}

export function registerEventSchemas(registry: OpenAPIRegistry): void {
  for (const definition of EVENT_DEFINITIONS) {
    const pascal = definition.type
      .split(/[._]/)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('');
    const name = `${pascal}V${definition.version}`;
    registry.register(name, definition.envelope.meta({ description: definition.description }));
  }
}
