import { apiPath } from '@hub/contracts';
import {
  createApiRegistry,
  generateOpenApiDocument,
  problemResponses,
  SECURITY_SCHEMES,
  type OpenApiDocument,
} from '@hub/contracts/openapi';
import { z } from 'zod';
import { CreateRecordSchema, RecordSchema } from './records.schemas.js';

export function buildOpenApi(): OpenApiDocument {
  const registry = createApiRegistry();
  registry.registerPath({
    method: 'post',
    path: apiPath('/records'),
    summary: 'Create a record',
    security: [{ [SECURITY_SCHEMES.gateway]: [] }],
    request: { body: { content: { 'application/json': { schema: CreateRecordSchema } } } },
    responses: {
      201: { description: 'Created', content: { 'application/json': { schema: RecordSchema } } },
      ...problemResponses(400, 401),
    },
  });
  registry.registerPath({
    method: 'get',
    path: apiPath('/records/{id}'),
    summary: 'Get a record',
    security: [{ [SECURITY_SCHEMES.gateway]: [] }, { [SECURITY_SCHEMES.service]: [] }],
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: { description: 'The record', content: { 'application/json': { schema: RecordSchema } } },
      ...problemResponses(401, 403, 404),
    },
  });
  return generateOpenApiDocument(registry, { service: 'records', version: '0.0.0-example' });
}
