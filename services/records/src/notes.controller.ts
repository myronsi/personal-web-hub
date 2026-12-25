import { isUuidV7, safeParseGlobalId, SCOPES } from '@hub/contracts';
import {
  CreateNoteRequestSchema as CreateSchema,
  ListQuerySchema,
  RecordIdParamsSchema as IdSchema,
  UpdateNoteRequestSchema as UpdateSchema,
  type CreateNoteRequest,
  type ListQuery,
  type RecordIdParams,
  type UpdateNoteRequest,
} from '@hub/contracts/api/records';
import {
  AllowPrincipals,
  CurrentPrincipal,
  DATABASE,
  OutboxRelay,
  ProblemError,
  RequireScopes,
  ZodValidationPipe as Zod,
  type Database,
  type Principal,
} from '@hub/service-kit';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { NotesStore, type Author } from './notes.store.js';

function authorOf(principal: Principal): Author {
  if (principal.kind === 'user') {
    return { ownerId: principal.userId, createdBy: 'user' };
  }
  if (principal.service === 'ai' && principal.actingUserId) {
    return { ownerId: principal.actingUserId, createdBy: 'ai' };
  }
  throw ProblemError.forbidden('Only ai may create notes, and only for a user');
}

function noteUuid({ id }: RecordIdParams): string {
  const parts = safeParseGlobalId(id);
  if (parts?.service !== 'records' || parts.type !== 'note' || !isUuidV7(parts.id)) {
    throw ProblemError.notFound(`Note ${id} does not exist`);
  }
  return parts.id;
}

function found<T>(value: T | undefined, { id }: RecordIdParams): T {
  if (value === undefined) {
    throw ProblemError.notFound(`Note ${id} does not exist`);
  }
  return value;
}

function decodeCursor(cursor: string | undefined, valid: (value: string) => boolean) {
  const value = cursor === undefined ? undefined : Buffer.from(cursor, 'base64url').toString();
  if (value !== undefined && !valid(value)) {
    throw ProblemError.badRequest('The cursor is not valid');
  }
  return value;
}

@Controller('v1/records')
export class NotesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(NotesStore) private readonly store: NotesStore,
    @Inject(OutboxRelay) private readonly relay: OutboxRelay,
  ) {}

  @Post()
  @HttpCode(201)
  @AllowPrincipals('user', 'service')
  @RequireScopes(SCOPES.records.write)
  async create(
    @Body(new Zod(CreateSchema)) body: CreateNoteRequest,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ) {
    const author = authorOf(principal);
    const result = await this.db.transaction((tx) =>
      this.store.create(tx, author, body.id, body.fields),
    );
    if (result === 'conflict') {
      throw ProblemError.conflict('This id is already taken');
    }
    if (result.created) {
      this.relay.wake();
    } else {
      response.status(200);
    }
    return result.note;
  }

  @Get()
  list(
    @Query(new Zod(ListQuerySchema)) query: ListQuery,
    @CurrentPrincipal() principal: Principal,
  ) {
    const afterId = decodeCursor(query.cursor, isUuidV7);
    return this.store.list(authorOf(principal).ownerId, query.limit, afterId);
  }

  @Get(':id')
  async get(@Param(new Zod(IdSchema)) params: RecordIdParams, @CurrentPrincipal() p: Principal) {
    return found(await this.store.get(this.db, authorOf(p).ownerId, noteUuid(params)), params);
  }

  @Patch(':id')
  async update(
    @Param(new Zod(IdSchema)) params: RecordIdParams,
    @Body(new Zod(UpdateSchema)) body: UpdateNoteRequest,
    @CurrentPrincipal() principal: Principal,
  ) {
    const author = authorOf(principal);
    const id = noteUuid(params);
    const result = await this.db.transaction((tx) =>
      this.store.update(tx, author, id, body.baseRevision, body.fields),
    );
    if (result === 'conflict') {
      throw ProblemError.conflict(
        `Note ${params.id} has a newer revision than ${body.baseRevision}`,
      );
    }
    this.relay.wake();
    return found(result === 'not_found' ? undefined : result, params);
  }

  @Get(':id/history')
  async history(
    @Param(new Zod(IdSchema)) params: RecordIdParams,
    @Query(new Zod(ListQuerySchema)) query: ListQuery,
    @CurrentPrincipal() principal: Principal,
  ) {
    const before = decodeCursor(query.cursor, (value) => /^[1-9][0-9]{0,8}$/.test(value));
    const ownerId = authorOf(principal).ownerId;
    const versions = await this.store.history(
      ownerId,
      noteUuid(params),
      query.limit,
      before ? Number(before) : undefined,
    );
    return found(versions, params);
  }
}
