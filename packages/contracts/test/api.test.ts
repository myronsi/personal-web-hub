import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { SERVICE_ROUTE_PREFIXES, type ApiRoute } from '../src/api.js';
import * as ai from '../src/api/ai/index.js';
import * as auth from '../src/api/auth/index.js';
import * as records from '../src/api/records/index.js';
import { generateApiDocument } from '../src/openapi/index.js';

const id = 'records:note:0193f4a8-6c1e-7b2a-9d3f-2a7c5e8b1d40';
const enrolmentId = '0193f4a8-6c1e-7b2a-9d3f-2a7c5e8b1d41';
const at = '2026-12-23T10:00:00.000Z';
const secret = 'A'.repeat(32);
const otpauthUri = `otpauth://totp/Hub:owner?secret=${secret}&issuer=Hub`;
const device = { name: 'Test laptop', platform: 'linux' } satisfies auth.Device;
const fields = { title: 'Buy oat milk', body: 'Two cartons.' } satisfies records.NoteFields;
const saved = { revision: 1, fields, createdAt: at, createdBy: 'ai' } as const;
const note = { id, type: 'note', ...saved, updatedAt: at } satisfies records.NoteRecord;
const version = { recordId: id, ...saved } satisfies records.NoteVersion;
const token = { accessToken: 'aaa.bbb.ccc', tokenType: 'Bearer', expiresIn: 600 } as const;

const enrolment = { enrolmentId, secret, otpauthUri, expiresAt: at };
const confirm = { enrolmentId, code: '123456', device } satisfies auth.TotpConfirmRequest;
const login = { code: '654321', device } satisfies auth.LoginRequest;
const deviceToken = 'r'.repeat(43);
const ids = { userId: 'u1', deviceId: 'd1' };
const session = { ...token, ...ids, deviceToken } satisfies auth.SessionResponse;
const refresh = { deviceToken } satisfies auth.RefreshRequest;
const cookies = { hub_refresh: deviceToken } satisfies auth.RefreshCookies;
const noteId = '0193f4a8-6c1e-7b2a-9d3f-2a7c5e8b1d40';
const create = { id: noteId, type: 'note', fields } satisfies records.CreateNoteRequest;
const update = { baseRevision: 1, fields: { body: 'Three.' } } satisfies records.UpdateNoteRequest;
const params = { id } satisfies records.RecordIdParams;
const query = { limit: 50, cursor: 'c1' } satisfies records.ListQuery;
const notePage = { items: [note], nextCursor: null } satisfies records.NoteRecordPage;
const versionPage = { items: [version], nextCursor: 'c2' } satisfies records.NoteVersionPage;
const message = { text: 'Remember to buy oat milk' } satisfies ai.SendMessageRequest;
const answer = { reply: 'Saved: Buy oat milk', recordId: id } satisfies ai.SendMessageResponse;

const cases: [string, z.ZodType, object, object][] = [
  [
    'TotpEnrolmentResponse',
    auth.TotpEnrolmentResponseSchema,
    enrolment satisfies auth.TotpEnrolmentResponse,
    { secret: 'not base32!' },
  ],
  ['TotpConfirmRequest', auth.TotpConfirmRequestSchema, confirm, { code: '12345a' }],
  ['LoginRequest', auth.LoginRequestSchema, login, { device: { ...device, name: ' ' } }],
  ['SessionResponse', auth.SessionResponseSchema, session, { accessToken: 'opaque' }],
  ['RefreshRequest', auth.RefreshRequestSchema, refresh, { deviceToken: 'short' }],
  ['RefreshCookies', auth.RefreshCookiesSchema, cookies, { hub_refresh: 'short' }],
  ['CreateNoteRequest', records.CreateNoteRequestSchema, create, { type: 'goal' }],
  ['UpdateNoteRequest', records.UpdateNoteRequestSchema, update, { fields: {} }],
  ['RecordIdParams', records.RecordIdParamsSchema, params, { id: '45' }],
  ['ListQuery', records.ListQuerySchema, query, { limit: '101' }],
  ['NoteRecord', records.NoteRecordSchema, note, { revision: 0 }],
  ['NoteRecordPage', records.NoteRecordPageSchema, notePage, { nextCursor: undefined }],
  ['NoteVersionPage', records.NoteVersionPageSchema, versionPage, { items: [note] }],
  ['SendMessageRequest', ai.SendMessageRequestSchema, message, { text: '   ' }],
  ['SendMessageResponse', ai.SendMessageResponseSchema, answer, { recordId: 'oat milk' }],
];

describe('M1 REST schemas', () => {
  it.each(cases)('%s: the valid example passes, the invalid fails', (_, schema, valid, change) => {
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('takes a new note only with a lowercase UUIDv7 as its id', () => {
    const accepts = (value: unknown) =>
      records.CreateNoteRequestSchema.safeParse({ ...create, id: value }).success;
    const refused = [undefined, noteId.toUpperCase(), noteId.replace('-7', '-4'), id];
    expect(refused.map(accepts)).toEqual([false, false, false, false]);
  });

  it('documents both answers to a create and the conflict', () => {
    const create = generateApiDocument('0.1.0').paths?.['/v1/records']?.post;
    expect(Object.keys(create?.responses ?? {})).toEqual(
      expect.arrayContaining(['200', '201', '409']),
    );
  });

  it('refuses NUL and lone surrogates that Postgres cannot store, keeps emoji and CJK', () => {
    const texts = (value: string) => [
      records.NoteFieldsSchema.safeParse({ title: value, body: '' }).success,
      records.NoteFieldsSchema.safeParse({ title: 'x', body: value }).success,
      ai.SendMessageRequestSchema.safeParse({ text: value }).success,
    ];
    for (const bad of ['a\u0000b', 'a\ud800b', 'a\udfffb', '\udc00\ud800']) {
      expect(texts(bad)).toEqual([false, false, false]);
    }
    expect(texts('Oat milk 🥛 牛奶')).toEqual([true, true, true]);
  });

  it('coerces list query strings and defaults the limit', () => {
    expect(records.ListQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(records.ListQuerySchema.parse({ limit: '5' })).toEqual({ limit: 5 });
  });
});

describe('M1 OpenAPI document', () => {
  const document = generateApiDocument('0.1.0');
  const exported: [keyof typeof SERVICE_ROUTE_PREFIXES, ApiRoute[]][] = [
    ['auth', Object.values(auth.AUTH_ROUTES)],
    ['records', Object.values(records.RECORDS_ROUTES)],
    ['ai', Object.values(ai.AI_ROUTES)],
  ];
  const routes = exported.flatMap(([, list]) => list);
  const operation = ({ method, path }: ApiRoute) => document.paths?.[path]?.[method];

  it('is OpenAPI 3.1 with every exported route and no other', () => {
    expect(document.openapi).toBe('3.1.0');
    const documented = Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method} ${path}`),
    );
    expect(documented.sort()).toEqual(routes.map((r) => `${r.method} ${r.path}`).sort());
  });

  it('refreshes by device token in the body or by the cookie', () => {
    const refreshOperation = operation(auth.AUTH_ROUTES.refresh);
    expect(refreshOperation?.requestBody).toMatchObject({ required: false });
    expect(refreshOperation?.parameters).toMatchObject([{ in: 'cookie', required: false }]);
  });

  it('puts every path under the Traefik prefix of its service', () => {
    for (const [service, list] of exported) {
      const prefixes = SERVICE_ROUTE_PREFIXES[service];
      expect(
        list.every(({ path }) => prefixes.some((p) => path.startsWith(p))),
        service,
      ).toBe(true);
    }
  });

  it('describes every error as problem details', () => {
    for (const route of routes) {
      const errors = Object.entries(operation(route)?.responses ?? {}).filter(([s]) => +s >= 400);
      expect(errors.length, route.path).toBeGreaterThan(0);
      for (const [, response] of errors) {
        expect(response).toMatchObject({
          content: {
            'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } },
          },
        });
      }
    }
  });
});
