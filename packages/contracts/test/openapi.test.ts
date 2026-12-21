import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiPath, GlobalIdSchema } from '../src/index.js';
import {
  createApiRegistry,
  generateOpenApiDocument,
  problemResponses,
  registerEventSchemas,
  SECURITY_SCHEMES,
} from '../src/openapi/index.js';

describe('OpenAPI generation', () => {
  it('generates a 3.1 document with problem responses and shared components', () => {
    const registry = createApiRegistry();
    const Note = registry.register('Note', z.object({ id: GlobalIdSchema, title: z.string() }));
    registry.registerPath({
      method: 'get',
      path: apiPath('/records/{id}'),
      security: [{ [SECURITY_SCHEMES.gateway]: [] }],
      request: { params: z.object({ id: z.string() }) },
      responses: {
        200: { description: 'The record', content: { 'application/json': { schema: Note } } },
        ...problemResponses(401, 404),
      },
    });
    registerEventSchemas(registry);

    const document = generateOpenApiDocument(registry, { service: 'records', version: '0.1.0' });
    expect(document.openapi).toBe('3.1.0');
    const operation = document.paths?.['/v1/records/{id}']?.get;
    expect(operation?.responses?.['404']).toMatchObject({
      content: {
        'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } },
      },
    });
    expect(document.components?.schemas).toHaveProperty('ProblemDetails');
    expect(document.components?.schemas).toHaveProperty('RecordsRecordCreatedV1');
    expect(document.components?.securitySchemes).toHaveProperty(SECURITY_SCHEMES.service);
  });

  it('refuses unversioned routes', () => {
    const registry = createApiRegistry();
    registry.registerPath({
      method: 'get',
      path: '/records',
      responses: { 200: { description: 'ok' } },
    });
    expect(() =>
      generateOpenApiDocument(registry, { service: 'records', version: '0.1.0' }),
    ).toThrow(/\/v1\//);
  });
});
