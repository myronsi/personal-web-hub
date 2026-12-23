import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  type RouteConfig,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { API_VERSION, PATHS } from '../api.js';
import * as ai from '../api/ai/index.js';
import * as auth from '../api/auth/index.js';
import * as records from '../api/records/index.js';
import { ForwardAuthHeadersSchema } from '../headers.js';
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

function json(schema: z.ZodType, description = 'OK') {
  return { description, content: { 'application/json': { schema } } };
}

function body(schema: z.ZodType) {
  return { body: { required: true, content: { 'application/json': { schema } } } };
}

const PUBLIC: RouteConfig['security'] = [];
const USER = [{ [SECURITY_SCHEMES.gateway]: [] }];
const USER_OR_SERVICE = [...USER, { [SECURITY_SCHEMES.service]: [] }];
const SET_REFRESH_COOKIE = `${auth.REFRESH_COOKIE_NAME}=<token>; HttpOnly; Secure; SameSite=Strict`;
const session = {
  ...json(auth.SessionResponseSchema),
  headers: {
    'Set-Cookie': { description: SET_REFRESH_COOKIE, schema: { type: 'string' as const } },
  },
};

export const API_ROUTE_CONFIGS: readonly RouteConfig[] = [
  {
    ...auth.AUTH_ROUTES.totpEnrol,
    security: PUBLIC,
    responses: { 201: json(auth.TotpEnrolmentResponseSchema), ...problemResponses(409, 429, 500) },
  },
  {
    ...auth.AUTH_ROUTES.totpConfirm,
    security: PUBLIC,
    request: body(auth.TotpConfirmRequestSchema),
    responses: { 200: session, ...problemResponses(400, 401, 404, 409, 429, 500) },
  },
  {
    ...auth.AUTH_ROUTES.login,
    security: PUBLIC,
    request: body(auth.LoginRequestSchema),
    responses: { 200: session, ...problemResponses(400, 401, 429, 500) },
  },
  {
    ...auth.AUTH_ROUTES.refresh,
    security: PUBLIC,
    request: { cookies: auth.RefreshCookiesSchema },
    responses: { 200: session, ...problemResponses(401, 500) },
  },
  {
    ...auth.AUTH_ROUTES.verify,
    security: PUBLIC,
    request: { headers: z.object({ authorization: z.string().startsWith('Bearer ') }) },
    responses: {
      200: { description: 'OK', headers: ForwardAuthHeadersSchema },
      ...problemResponses(401),
    },
  },
  {
    ...records.RECORDS_ROUTES.create,
    security: USER_OR_SERVICE,
    request: body(records.CreateNoteRequestSchema),
    responses: { 201: json(records.NoteRecordSchema), ...problemResponses(400, 401, 403, 500) },
  },
  {
    ...records.RECORDS_ROUTES.list,
    security: USER_OR_SERVICE,
    request: { query: records.ListQuerySchema },
    responses: { 200: json(records.NoteRecordPageSchema), ...problemResponses(400, 401, 403, 500) },
  },
  {
    ...records.RECORDS_ROUTES.get,
    security: USER_OR_SERVICE,
    request: { params: records.RecordIdParamsSchema },
    responses: {
      200: json(records.NoteRecordSchema),
      ...problemResponses(400, 401, 403, 404, 500),
    },
  },
  {
    ...records.RECORDS_ROUTES.update,
    security: USER_OR_SERVICE,
    request: { params: records.RecordIdParamsSchema, ...body(records.UpdateNoteRequestSchema) },
    responses: {
      200: json(records.NoteRecordSchema),
      ...problemResponses(400, 401, 403, 404, 409, 500),
    },
  },
  {
    ...records.RECORDS_ROUTES.history,
    security: USER_OR_SERVICE,
    request: { params: records.RecordIdParamsSchema, query: records.ListQuerySchema },
    responses: {
      200: json(records.NoteVersionPageSchema),
      ...problemResponses(400, 401, 403, 404, 500),
    },
  },
  {
    ...ai.AI_ROUTES.sendMessage,
    security: USER,
    request: body(ai.SendMessageRequestSchema),
    responses: {
      200: json(ai.SendMessageResponseSchema),
      ...problemResponses(400, 401, 429, 500, 503),
    },
  },
];

export function generateApiDocument(version: string): OpenApiDocument {
  const registry = createApiRegistry();
  for (const route of API_ROUTE_CONFIGS) {
    registry.registerPath(route);
  }
  return generateOpenApiDocument(registry, { service: 'api', version });
}
